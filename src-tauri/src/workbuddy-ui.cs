// 独立 UIA 进程：仅响应设备动作，不读取日志正文、不注入 WorkBuddy、不自动批准。
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using AiMicro.Accessibility;
using System.Windows.Forms;

namespace AiMicro {
    // 与系统隔离的选择状态，测试不需要打开或查询桌面。
    public sealed class ChoiceState {
        public string Panel = "";
        public int Index = -1;
        public long Until;
        public void Clear() { Panel = ""; Index = -1; Until = 0; }
        public int Move(string panel, int count, int direction, long now, bool cycle = false) {
            if (count < 1 || count > 10 || String.IsNullOrEmpty(panel)) { Clear(); return -1; }
            if (Panel != panel || now > Until) Index = -1;
            // 普通问答首尾循环；授权面板保持原来的边界行为。
            Index = Index < 0 ? (direction > 0 ? 0 : count - 1) : cycle
                ? (Index + (direction > 0 ? 1 : count - 1)) % count
                : Math.Max(0, Math.Min(count - 1, Index + direction));
            Panel = panel; Until = now + 15000; return Index;
        }
        public bool CanConfirm(string panel, int count, bool focused, long now) {
            return focused && Panel == panel && Index >= 0 && Index < count && now <= Until;
        }
        public static int Kind(string name) {
            string label = Regex.Replace(name ?? "", @"^\s*[1-4]?[\s.、]*", "").Trim().ToLowerInvariant();
            switch (label) {
                case "允许": case "允许一次": case "仅本次允许": case "allow": case "allow once": return 1;
                case "本次会话内始终允许": case "本会话内始终允许": case "本次会话始终允许":
                case "always allow in this session": case "allow for this session": return 2;
                case "拒绝": case "不允许": case "deny": case "reject": return 3;
                default: return 0;
            }
        }
        public static bool IsApproval(string[] labels, string context) {
            if (labels.Length < 2 || labels.Length > 4) return false;
            var kinds = new HashSet<int>();
            foreach (string label in labels) { int kind = Kind(label); if (kind == 0 || !kinds.Add(kind)) return false; }
            return kinds.Contains(1) && kinds.Contains(3) && Regex.IsMatch(context ?? "",
                "正在尝试|安全风险|当前命令|授权|请求访问|请求执行|permission|approval|trying to|command", RegexOptions.IgnoreCase);
        }
    }
    public sealed class UiReply {
        public string kind;
        public string message;
        public bool selection;
        public UiReply(string type, string text) { kind = type; message = text; }
    }
    // Electron 的 SetFocus 返回时，辅助功能焦点可能尚未更新。
    // 只等待目标焦点确认，期间持续核验前台/修饰键/动作期限；不发送额外按键。
    public static class FocusReceipt {
        public static bool Wait(Func<bool> focused, Func<bool> valid, int budgetMs) {
            var clock=Stopwatch.StartNew();
            while (valid()) {
                if (focused()) return valid();
                if (clock.ElapsedMilliseconds >= budgetMs) return false;
                Thread.Sleep(10);
            }
            return false;
        }
    }
    // Electron 可将卡片容器从辅助功能树中省略。用语义与布局共同核验平级节点。
    public sealed class ApprovalFragment {
        public string Id, Name;
        public double Left, Top, Width, Height;
        public bool Button, Enabled, Input;
    }
    // 普通问答卡片：必须同时具有题目导航、全部跳过、连续编号选项与补充输入框。
    // 不能仅凭“1 ...”文本把历史回答中的列表当成当前问题。
    public sealed class FlatQuestion {
        public string Identity;
        public string[] Options;
        public static bool Previous(string name) {return name=="上一题" || name=="Previous question";}
        public static bool Next(string name) {return name=="下一题" || name=="Next question";}
        public static bool Skip(string name) {return name=="全部跳过" || name=="Skip all";}
        public static bool Other(string name) {return name=="其他（输入你的答案）" || name=="Other (type your answer)";}
        public static int Number(string name) {
            var match=Regex.Match(name??"",@"^\s*([1-9])\s+\S");
            return match.Success?Int32.Parse(match.Groups[1].Value):0;
        }
        public static FlatQuestion Match(ApprovalFragment[] fragments) {
            var previous=new List<ApprovalFragment>();
            foreach(var f in fragments)if(f.Button && Previous(f.Name))previous.Add(f);
            if(previous.Count!=1)return null;
            var prev=previous[0];
            var next=new List<ApprovalFragment>();var skip=new List<ApprovalFragment>();
            foreach(var f in fragments)if(f.Button && Math.Abs(f.Top-prev.Top)<=8) {
                if(Next(f.Name) && f.Left>prev.Left)next.Add(f);
                if(Skip(f.Name) && f.Left>prev.Left)skip.Add(f);
            }
            if(next.Count!=1 || skip.Count!=1 || skip[0].Left<=next[0].Left)return null;
            var options=new List<ApprovalFragment>();
            foreach(var f in fragments)if(f.Button && Number(f.Name)>0 && f.Width>=160 && f.Height>=12 &&
                f.Top>=prev.Top+prev.Height-2 && f.Top<prev.Top+prev.Height*24 &&
                f.Left<prev.Left && f.Left+f.Width>=skip[0].Left+skip[0].Width-8)options.Add(f);
            if(options.Count<1 || options.Count>9)return null;
            options.Sort((a,b)=>a.Top.CompareTo(b.Top));var first=options[0];
            if(first.Top-prev.Top>first.Height*2)return null;
            double bottom=first.Top;var ids=new List<string>();
            for(int i=0;i<options.Count;i++) {
                var f=options[i];
                if(!f.Enabled || Number(f.Name)!=i+1 || Math.Abs(f.Left-first.Left)>8 || Math.Abs(f.Width-first.Width)>16 ||
                    f.Top<bottom-2 || f.Top-bottom>first.Height || f.Height<first.Height*.5 || f.Height>first.Height*2)return null;
                bottom=f.Top+f.Height;ids.Add(f.Id);
            }
            var inputs=new List<ApprovalFragment>();var titles=new List<ApprovalFragment>();
            foreach(var f in fragments) {
                if(f.Input && Other(f.Name) && f.Top>=bottom-2 && f.Top-bottom<first.Height*2 &&
                    f.Left>=first.Left && f.Left<first.Left+first.Width*.3 && f.Left+f.Width<=first.Left+first.Width+8)inputs.Add(f);
                if(!f.Button && !f.Input && !String.IsNullOrWhiteSpace(f.Name) && Math.Abs(f.Top-prev.Top)<=8 &&
                    f.Left>=first.Left-8 && f.Left+f.Width<prev.Left-8)titles.Add(f);
            }
            if(inputs.Count!=1 || titles.Count!=1)return null;
            var identity=new StringBuilder("question|");
            foreach(var f in new[]{prev,next[0],skip[0],titles[0],inputs[0]})identity.Append(f.Id).Append(':').Append(f.Name).Append('|');
            var page=new SortedSet<string>();
            foreach(var f in fragments)if(!f.Button && !f.Input && Math.Abs(f.Top-prev.Top)<=8 && f.Left>prev.Left)
                page.Add(f.Id+":"+f.Name);
            foreach(var value in page)identity.Append(value).Append('|');
            foreach(var f in options)identity.Append(f.Id).Append(':').Append(f.Name).Append('|');
            ids.Add(inputs[0].Id);
            return new FlatQuestion {Identity=identity.ToString(),Options=ids.ToArray()};
        }
    }
    public sealed class FlatApproval {
        public string Identity;
        public string[] Options;
        public static bool Header(string text) {
            return Regex.IsMatch(text ?? "", @"^(正在尝试|请求访问|请求执行|Requesting permission|Trying to)", RegexOptions.IgnoreCase);
        }
        public static bool Detail(string text) {
            return Regex.IsMatch(text ?? "", @"^(当前命令|网址|路径|文件|Command|URL|Path|File)\s*[:：]", RegexOptions.IgnoreCase);
        }
        public static FlatApproval Match(ApprovalFragment[] fragments) {
            var options = new List<ApprovalFragment>();
            foreach (var item in fragments) if (item.Button && ChoiceState.Kind(item.Name) != 0) options.Add(item);
            if (options.Count < 2 || options.Count > 4) return null;
            options.Sort(delegate(ApprovalFragment a, ApprovalFragment b) { return a.Top.CompareTo(b.Top); });
            var first = options[0];
            if (first.Width < 160 || first.Height < 12) return null;
            var labels = new List<string>(); var ids = new List<string>();
            double lastBottom = first.Top;
            foreach (var option in options) {
                if (!option.Enabled || Math.Abs(option.Left - first.Left) > first.Height ||
                    Math.Abs(option.Width - first.Width) > first.Height * 2 ||
                    option.Top < lastBottom - 2 || option.Top - lastBottom > first.Height * 1.5 ||
                    option.Height < first.Height * .5 || option.Height > first.Height * 2) return null;
                labels.Add(option.Name); ids.Add(option.Id); lastBottom = option.Top + option.Height;
            }
            var headers = new List<ApprovalFragment>();
            foreach (var item in fragments) if (!item.Button && Header(item.Name) &&
                item.Top < first.Top && first.Top - item.Top < first.Height * 9 &&
                item.Left >= first.Left - first.Height && item.Left < first.Left + first.Width * .5) headers.Add(item);
            if (headers.Count != 1) return null;
            var header = headers[0]; var details = new List<ApprovalFragment>();
            foreach (var item in fragments) if (Detail(item.Name) && item.Top >= header.Top + header.Height - 2 &&
                item.Top + item.Height <= first.Top + 2 && item.Left >= first.Left - first.Height &&
                item.Left < first.Left + first.Width * .5) details.Add(item);
            if (details.Count == 0 || !ChoiceState.IsApproval(labels.ToArray(),header.Name)) return null;
            // 按钮子文本与父按钮可能都上报详情，去重后排序，保证身份不依赖遍历顺序。
            var context = new SortedSet<string>();
            foreach (var detail in details) context.Add(detail.Id + ":" + detail.Name);
            var identity = new StringBuilder("flat|").Append(header.Id).Append(':').Append(header.Name);
            foreach (var detail in context) identity.Append('|').Append(detail);
            foreach (var option in options) identity.Append('|').Append(option.Id).Append(':').Append(option.Name);
            return new FlatApproval { Identity = identity.ToString(), Options = ids.ToArray() };
        }
    }
    public sealed class WorkBuddyAdapter {
        // ProcessName 不含 .exe。两处窗口校验均须与 platform.rs 的主程序列表保持一致。
        internal static bool AllowedProcess(string name) {
#if AI_MICRO_UI_TEST
            return String.Equals(name, "AiMicroWorkBuddyFixture", StringComparison.OrdinalIgnoreCase);
#else
            return String.Equals(name, "WorkBuddy", StringComparison.OrdinalIgnoreCase)
                || String.Equals(name, "WorkBuddy-app", StringComparison.OrdinalIgnoreCase);
#endif
        }
        [ThreadStatic] static Stopwatch traceClock;
        static void Trace(string stage) {
            if (traceClock == null) traceClock=Stopwatch.StartNew();
            Console.Error.WriteLine("UIA " + stage + " " + traceClock.ElapsedMilliseconds + "ms"); Console.Error.Flush();
        }
        [DllImport("user32.dll")] internal static extern IntPtr GetForegroundWindow();
        [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
        [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
        [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
        readonly ChoiceState state = new ChoiceState();
        readonly Outline outline = new Outline();
        AutomationElement editingInput;
        static long Now() { return DateTimeOffset.UtcNow.ToUnixTimeMilliseconds(); }
        static string Id(AutomationElement e) { return String.Join(".", e.GetRuntimeId()); }
        static bool Visible(AutomationElement e) {
            var c = e.Current; var r = c.BoundingRectangle;
            return !c.IsOffscreen && !r.IsEmpty && r.Width > 1 && r.Height > 1;
        }
        static bool Guard(IntPtr window, long deadline) {
            if (Now() > deadline || window == IntPtr.Zero || GetForegroundWindow() != window) {
                uint foregroundPid;GetWindowThreadProcessId(GetForegroundWindow(),out foregroundPid);
                Trace("guard-window:"+GetForegroundWindow()+":expected:"+window+":pid:"+foregroundPid+":expired:"+(Now()>deadline));return false;
            }
            foreach (int key in new int[] { 0x10, 0x11, 0x12, 0x5B, 0x5C }) if (GetAsyncKeyState(key) < 0) {Trace("guard-modifier");return false;}
            uint pid; GetWindowThreadProcessId(window, out pid);
            using (var process = Process.GetProcessById((int)pid)) {
                return AllowedProcess(process.ProcessName);
            }
        }
        void Clear() { state.Clear(); outline.Hide(); editingInput=null; }
        public WorkBuddyAdapter() { SetProcessDPIAware(); }
        sealed class Panel {
            public AutomationElement Card;
            public List<AutomationElement> Buttons;
            public string Identity;
            public Func<bool> IsCurrent;
        }
        static string Context(AutomationElement card) {
            var texts = card.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Text));
            if (texts.Count > 100) return "";
            var result = new StringBuilder(card.Current.Name);
            foreach (AutomationElement text in texts) if (Visible(text)) result.Append('\n').Append(text.Current.Name);
            return result.ToString();
        }
        static CacheRequest SnapshotCache() {
            var cache = new CacheRequest();
            cache.Add(AutomationElement.ControlTypeProperty); cache.Add(AutomationElement.NameProperty); cache.Add(AutomationElement.BoundingRectangleProperty);
            cache.Add(AutomationElement.IsOffscreenProperty); cache.Add(AutomationElement.IsEnabledProperty);
            return cache;
        }
        static AutomationElementCollection Snapshot(AutomationElement root) {
            Trace("snapshot-start");
            var condition=new OrCondition(new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Edit),new OrCondition(new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Button),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Text)),new OrCondition(
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Menu),
                new PropertyCondition(AutomationElement.ControlTypeProperty,ControlType.Window))));
            var cache=SnapshotCache(); using(cache.Activate()) {
                var nodes=root.FindAll(TreeScope.Descendants,condition); Trace("snapshot-done:"+nodes.Count); return nodes;
            }
        }
        static ApprovalFragment Fragment(AutomationElement element, bool button) {
            var c = element.Cached; var r = c.BoundingRectangle;
            if (c.IsOffscreen || r.IsEmpty || r.Width < 1 || r.Height < 1) return null;
            return new ApprovalFragment {Id=Id(element),Name=c.Name,Left=r.Left,Top=r.Top,Width=r.Width,Height=r.Height,Button=button,Enabled=c.IsEnabled};
        }
        static Panel FindFlatPanel(AutomationElement root, AutomationElementCollection buttons) {
            Trace("flat-buttons");
            var fragments = new List<ApprovalFragment>(); var elements = new Dictionary<string,AutomationElement>();
            foreach (AutomationElement button in buttons) {
                if(button.Cached.ControlType!=ControlType.Button) continue;
                string name = button.Cached.Name;
                if (ChoiceState.Kind(name)==0 && !FlatApproval.Detail(name)) continue;
                var item = Fragment(button,true); if(item!=null) { fragments.Add(item); elements[item.Id]=button; }
            }
            var texts=buttons;
            foreach (AutomationElement text in texts) {
                if(text.Cached.ControlType!=ControlType.Text) continue;
                string name=text.Cached.Name;
                if (!FlatApproval.Header(name) && !FlatApproval.Detail(name)) continue;
                var item=Fragment(text,false); if(item!=null) fragments.Add(item);
            }
            Trace("flat-texts-done:" + texts.Count + ":fragments:" + fragments.Count);
            var match=FlatApproval.Match(fragments.ToArray()); if(match==null)return null;
            var options=new List<AutomationElement>(); foreach(string id in match.Options) options.Add(elements[id]);
            return new Panel {Buttons=options,Identity=match.Identity};
        }
        static Panel FindPanel(AutomationElement root, out bool suspicious, AutomationElementCollection snapshot=null) {
            Trace("buttons-start");
            suspicious = false;
            var all=snapshot??Snapshot(root);
            if(all.Count>4000)throw new InvalidOperationException("界面控件过多");
            var possible = new List<AutomationElement>();
            foreach (AutomationElement button in all) if (button.Cached.ControlType==ControlType.Button && !button.Cached.IsOffscreen && !button.Cached.BoundingRectangle.IsEmpty && ChoiceState.Kind(button.Cached.Name) != 0) possible.Add(button);
            suspicious = possible.Count > 0;
            Trace("options:" + possible.Count);
            bool questionSeen;var question=FindQuestionPanel(all,out questionSeen);
            if(questionSeen) {
                suspicious=true;
                if(question==null)return null;
                foreach(var option in possible)if(!question.Buttons.Exists(button=>button.Equals(option)))return null;
                return question;
            }
            if (!suspicious) return null;
            var flat=FindFlatPanel(root,all); if(flat!=null)return flat;
            Trace("hierarchy-fallback");
            var groups = new Dictionary<string, Panel>();
            foreach (var button in possible) {
                AutomationElement parent = TreeWalker.RawViewWalker.GetParent(button);
                for (int level = 0; level < 4 && parent != null && !parent.Equals(root); level++) {
                    var card = TreeWalker.RawViewWalker.GetParent(parent);
                    if (card == null || card.Equals(root) || card.Current.ControlType == ControlType.Document || card.Current.ControlType == ControlType.Window) break;
                    var children = parent.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.ControlTypeProperty, ControlType.Button));
                    var options = new List<AutomationElement>(); var labels = new List<string>();
                    foreach (AutomationElement child in children) {
                        // 辅助说明按钮可留在选项旁，不作为审批选项。
                        if (Visible(child) && ChoiceState.Kind(child.Current.Name) != 0) { options.Add(child); labels.Add(child.Current.Name); }
                    }
                    string context = options.Count >= 2 && options.Count <= 4 ? Context(card) : "";
                    if (ChoiceState.IsApproval(labels.ToArray(), context)) {
                        options.Sort(delegate(AutomationElement a, AutomationElement b) { return a.Current.BoundingRectangle.Top.CompareTo(b.Current.BoundingRectangle.Top); });
                        string identity = Id(card) + "|" + context;
                        foreach (var option in options) identity += "|" + Id(option) + ":" + option.Current.Name;
                        groups[Id(card)] = new Panel { Card = card, Buttons = options, Identity = identity };
                        break;
                    }
                    parent = card;
                }
            }
            // 多个可见面板不能靠第一个匹配猜测。
            if (groups.Count != 1) return null;
            foreach (var panel in groups.Values) return panel;
            return null;
        }
        static Panel FindQuestionPanel(AutomationElementCollection nodes,out bool seen) {
            seen=false;var headers=new List<double>();
            foreach(AutomationElement e in nodes) {
                var c=e.Cached;if(c.IsOffscreen)continue;
                if(c.ControlType==ControlType.Button && FlatQuestion.Previous(c.Name))headers.Add(c.BoundingRectangle.Top);
                if(c.ControlType==ControlType.Edit && FlatQuestion.Other(c.Name))seen=true;
            }
            if(headers.Count==0)return null;
            seen=true;var fragments=new List<ApprovalFragment>();var elements=new Dictionary<string,AutomationElement>();
            foreach(AutomationElement e in nodes) {
                var c=e.Cached;bool button=c.ControlType==ControlType.Button,input=c.ControlType==ControlType.Edit;
                bool relevant=button?(FlatQuestion.Previous(c.Name)||FlatQuestion.Next(c.Name)||FlatQuestion.Skip(c.Name)||FlatQuestion.Number(c.Name)>0):
                    input?FlatQuestion.Other(c.Name):c.ControlType==ControlType.Text && headers.Exists(y=>Math.Abs(y-c.BoundingRectangle.Top)<=8);
                if(!relevant)continue;var f=Fragment(e,button);if(f==null)continue;f.Input=input;
                fragments.Add(f);elements[f.Id]=e;
            }
            var match=FlatQuestion.Match(fragments.ToArray());if(match==null)return null;
            var choices=new List<AutomationElement>();foreach(var id in match.Options)choices.Add(elements[id]);
            Trace("question-options:"+choices.Count);
            // 确认前直接复核同一卡片节点，避免再次遍历整窗耗尽动作期限。
            Func<bool> current=()=>{
                foreach(var f in fragments) {
                    var c=elements[f.Id].Current;var r=c.BoundingRectangle;
                    if(c.IsOffscreen || c.Name!=f.Name || c.IsEnabled!=f.Enabled ||
                        r.Left!=f.Left || r.Top!=f.Top || r.Width!=f.Width || r.Height!=f.Height)return false;
                }
                return true;
            };
            return new Panel {Buttons=choices,Identity=match.Identity,IsCurrent=current};
        }
        static bool HasPopup(AutomationElementCollection nodes) {
            foreach(AutomationElement node in nodes) {
                var c=node.Cached;
                if((c.ControlType==ControlType.Menu || c.ControlType==ControlType.Window) && !c.IsOffscreen && !c.BoundingRectangle.IsEmpty) return true;
            }
            return false;
        }
        // 只读诊断入口：不设置焦点、不显示蓝框、不滚动、不确认。
        public UiReply Inspect(long handle) {
            traceClock=Stopwatch.StartNew(); Trace("inspect:" + Thread.CurrentThread.GetApartmentState());
            uint pid; GetWindowThreadProcessId(new IntPtr(handle),out pid);
            using(var process=Process.GetProcessById((int)pid)) {
                if(!AllowedProcess(process.ProcessName)) return new UiReply("error","非 WorkBuddy 窗口");
            }
            var root=AutomationElement.FromHandle(new IntPtr(handle)); Trace("root");
            var snapshot=Snapshot(root); bool popup=HasPopup(snapshot); bool suspicious; var panel=FindPanel(root,out suspicious,snapshot); Trace("inspect-done");
            return new UiReply("inspect","popup="+popup+"; candidates="+suspicious+"; options="+(panel==null?0:panel.Buttons.Count));
        }
        public UiReply Execute(long handle, string action, long expires) {
            traceClock=Stopwatch.StartNew(); Trace("execute:" + action + ":" + Thread.CurrentThread.GetApartmentState());
            IntPtr window = new IntPtr(handle);
            try {
                if (!Guard(window, expires)) { Clear(); return new UiReply("error", "WorkBuddy 已离开前台或动作已过期"); }
                // K13 已明确进入补充输入后，方向键交还输入框；再次 K13 走原 Enter 发送。
                // 不读取输入内容，也不覆盖用户草稿。焦点离开后停止复用输入状态。
                if(editingInput!=null) {
                    if(editingInput.Equals(AutomationElement.FocusedElement) && Visible(editingInput) && editingInput.Current.IsEnabled)
                        return new UiReply("pass","正在输入其他补充");
                    editingInput=null;
                }
                var root = AutomationElement.FromHandle(window);
                Trace("root");
                var snapshot=Snapshot(root);
                if (HasPopup(snapshot)) { Clear(); return new UiReply("error", "请先关闭 WorkBuddy 的菜单或其他弹窗"); }
                if (action == "scroll-up" || action == "scroll-down") return Scroll(root, window, expires, action == "scroll-up");
                if (action != "next" && action != "previous" && action != "confirm") return new UiReply("error", "不支持的适配动作");
                bool suspicious; var panel = FindPanel(root, out suspicious,snapshot);
                if (panel == null) {
                    Clear();
                    if (suspicious) return new UiReply("error", "选项面板已变化，请重新选择");
                    // 没有审批时恢复原键盘语义，兼容 Electron 的自定义编辑器。
                    if (!Guard(window, expires)) return new UiReply("error", "WorkBuddy 已离开前台或动作已过期");
                    return new UiReply("pass", "已发送原快捷键");
                }
                foreach (var option in panel.Buttons) if (!option.Current.IsEnabled) { Clear(); return new UiReply("error", "选项面板正在处理，请稍后再试"); }
                string identity = handle + "|" + panel.Identity;
                if (action == "confirm") {
                    int index = state.Index;
                    bool focused = index >= 0 && index < panel.Buttons.Count && panel.Buttons[index].Equals(AutomationElement.FocusedElement);
                    if (!state.CanConfirm(identity, panel.Buttons.Count, focused, Now())) { Clear(); return new UiReply("error", "先用摇杆上下选择，再按 K13 确认"); }
                    var option = panel.Buttons[index];
                    // 执行前再次核对面板内容、焦点、前台与期限；选择不跨请求复用。
                    bool same;
                    if(panel.IsCurrent!=null) same=panel.IsCurrent();
                    else {bool changed;var latest=FindPanel(root,out changed);same=latest!=null && latest.Identity==panel.Identity;}
                    if (!same || !option.Equals(AutomationElement.FocusedElement) || !Guard(window, expires)) {
                        Clear(); return new UiReply("error", "选项已变化，请重新选择");
                    }
                    if(panel.IsCurrent!=null && option.Current.ControlType==ControlType.Edit) {
                        Clear();editingInput=option;
                        return new UiReply("done","已进入其他补充，请输入内容，再按 K13 提交");
                    }
                    object pattern;
                    if (!option.TryGetCurrentPattern(InvokePattern.Pattern, out pattern)) { Clear(); return new UiReply("error", "当前选项不支持辅助功能确认"); }
                    string label = option.Current.Name; Clear();
                    ((InvokePattern)pattern).Invoke();
                    return new UiReply("done", "已确认：" + label);
                }
                Trace("selection:before:"+state.Index+":same-panel:"+(state.Panel==identity));
                int selected = state.Move(identity, panel.Buttons.Count, action == "next" ? 1 : -1, Now(), panel.IsCurrent!=null);
                var target = panel.Buttons[selected];
                if (!target.Current.IsKeyboardFocusable || !Guard(window, expires)) { Clear(); return new UiReply("error", "选项暂时无法取得焦点，请再试一次"); }
                target.SetFocus(); // 只定位，绝不调用 Invoke 或 SelectionItem。
                Trace("focus-requested:"+selected);
                if (!FocusReceipt.Wait(() => target.Equals(AutomationElement.FocusedElement), () => Guard(window, expires), 150)) {
                    Trace("focus-unconfirmed:"+selected); Clear(); return new UiReply("error", "选项焦点未生效，请再试一次");
                }
                Trace("focus-confirmed:"+selected);
                if(!outline.Show(window, target, state.Until)) {Clear(); return new UiReply("error","选项已识别，但蓝框尚未显示，请再试一次");}
                Trace("outline-visible");
                return new UiReply("done", target.Current.ControlType==ControlType.Edit
                    ? "已选中：其他补充；按 K13 进入输入"
                    : "已选中：" + target.Current.Name + "；按 K13 确认") { selection = true };
            } catch (Exception error) {
                Trace("error:" + error.GetType().Name);
                Clear(); return new UiReply("error", "WorkBuddy 界面暂时不可访问，请检查窗口或权限后重试");
            }
        }
        UiReply Scroll(AutomationElement root, IntPtr window, long expires, bool up) {
            var bounds = root.Current.BoundingRectangle;
            var nodes = root.FindAll(TreeScope.Descendants, new PropertyCondition(AutomationElement.IsScrollPatternAvailableProperty, true));
            AutomationElement best = null; double area = 0, second = 0;
            foreach (AutomationElement node in nodes) {
                if (!Visible(node) || !node.Current.IsEnabled || node.Current.ControlType == ControlType.Edit) continue;
                var r = node.Current.BoundingRectangle; object candidate;
                // 排除左侧会话栏、小型代码框、输入框；不依赖鼠标所在位置。
                if (r.Width < bounds.Width * .40 || r.Height < bounds.Height * .22 || r.Left > bounds.Left + bounds.Width * .50 || r.Left + r.Width / 2 < bounds.Left + bounds.Width * .35) continue;
                if (!node.TryGetCurrentPattern(ScrollPattern.Pattern, out candidate) || !((ScrollPattern)candidate).Current.VerticallyScrollable) continue;
                double size = r.Width * r.Height;
                if (size > area) { second = area; area = size; best = node; } else second = Math.Max(second, size);
            }
            if (best == null) return new UiReply("error", "当前正文没有可滚动区域，或 WorkBuddy 未提供滚动接口");
            if (second > area * .85) return new UiReply("error", "存在多个正文区域，请关闭预览面板后再滚动");
            object pattern;
            if (!Guard(window, expires) || !best.TryGetCurrentPattern(ScrollPattern.Pattern, out pattern)) return new UiReply("error", "正文区域已变化，请再试一次");
            ((ScrollPattern)pattern).Scroll(ScrollAmount.NoAmount, up ? ScrollAmount.SmallDecrement : ScrollAmount.SmallIncrement);
            return new UiReply("done", up ? "已向上浏览正文" : "已向下浏览正文");
        }
        // 点击穿透、不激活窗口的蓝色轮廓；不改变 WorkBuddy 自身的默认选择样式。
        sealed class Outline {
            Border form;
            readonly object gate = new object();
            public void Hide() { lock (gate) { if (form != null && !form.IsDisposed) try { form.BeginInvoke((Action)(() => form.Hide())); } catch (InvalidOperationException) {} } }
            public bool Show(IntPtr owner, AutomationElement element, long until) {
                lock (gate) {
                    if (form == null) {
                        var ready = new ManualResetEvent(false);
                        var thread = new Thread(() => { var created = new Border(); var handle = created.Handle; form = created; ready.Set(); Application.Run(created.Context); });
                        thread.IsBackground = true; thread.SetApartmentState(ApartmentState.STA); thread.Start(); ready.WaitOne(200);
                    }
                    if (form == null) return false;
                    var completed=new ManualResetEvent(false); bool visible=false;
                    form.BeginInvoke((Action)(() => { visible=form.Mark(owner,element,until); completed.Set(); }));
                    if(!completed.WaitOne(250))return false;
                    completed.Dispose();return visible;
                }
            }
        }
        sealed class Border : Form {
            public readonly ApplicationContext Context = new ApplicationContext();
            readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer();
            IntPtr owner; AutomationElement target; long until;
            protected override bool ShowWithoutActivation { get { return true; } }
            protected override CreateParams CreateParams { get { var p = base.CreateParams; p.ExStyle |= 0x08000000 | 0x00000020 | 0x00000080; return p; } }
            public Border() {
                FormBorderStyle = FormBorderStyle.None; ShowInTaskbar = false; TopMost = true; BackColor = Color.RoyalBlue; Opacity=.95;
                timer.Interval = 120;
                timer.Tick += delegate { try {
                    if (GetForegroundWindow() != owner || Now() > until || target == null || !target.Equals(AutomationElement.FocusedElement) || !Visible(target)) { Hide(); timer.Stop(); return; }
                    Position();
                } catch { Hide(); timer.Stop(); } };
            }
            void Position() {
                var r = target.Current.BoundingRectangle;
                Bounds = new Rectangle((int)r.Left - 2, (int)r.Top - 2, (int)r.Width + 4, (int)r.Height + 4);
                var region = new Region(new Rectangle(0, 0, Width, Height));
                region.Exclude(new Rectangle(3, 3, Math.Max(0, Width - 6), Math.Max(0, Height - 6)));
                var old = Region; Region = region; if (old != null) old.Dispose();
            }
            public bool Mark(IntPtr handle, AutomationElement element, long expires) {
                owner = handle; target = element; until = expires;
                try { Position(); Show(); timer.Start(); return Visible; } catch { Hide(); return false; }
            }
        }
    }
}
