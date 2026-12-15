// 仅封装适配器用到的原生 UIA 接口，避免旧托管 UIA 的 MSAA 代理逐节点扫描。
namespace AiMicro.Accessibility {
    using System;
    using System.Collections;
    using System.Collections.Generic;
    using System.Windows;
    using N = AiMicro.NativeUia;
    static class Client {
        [ThreadStatic] static N.IUIAutomation instance;
        internal static N.IUIAutomation Uia { get { return instance ?? (instance = new N.CUIAutomationClass()); } }
    }
    [Flags] public enum TreeScope { Element=1, Children=2, Descendants=4 }
    public sealed class ControlType {
        internal readonly int Id;
        ControlType(int id) { Id=id; }
        public static readonly ControlType Button=new ControlType(50000), Edit=new ControlType(50004),
            Menu=new ControlType(50009), Text=new ControlType(50020), Document=new ControlType(50030), Window=new ControlType(50032);
        internal static ControlType From(int id) {
            foreach(var type in new[]{Button,Edit,Menu,Text,Document,Window}) if(type.Id==id)return type;
            return new ControlType(id);
        }
        public string ProgrammaticName { get { return "ControlType:"+Id; } }
    }
    public class Condition { internal N.IUIAutomationCondition Native; }
    public sealed class PropertyCondition : Condition {
        public PropertyCondition(int property,object value) {
            var type=value as ControlType;
            Native=Client.Uia.CreatePropertyCondition(property,type==null?value:(object)type.Id);
        }
    }
    public sealed class OrCondition : Condition {
        public OrCondition(Condition left,Condition right) { Native=Client.Uia.CreateOrCondition(left.Native,right.Native); }
    }
    public sealed class CacheRequest {
        [ThreadStatic] internal static CacheRequest Active;
        internal readonly N.IUIAutomationCacheRequest Native=Client.Uia.CreateCacheRequest();
        public CacheRequest() { Native.TreeScope=N.TreeScope.TreeScope_Element; Native.TreeFilter=Client.Uia.RawViewCondition; }
        public void Add(int property) { Native.AddProperty(property); }
        sealed class Restore : IDisposable {
            readonly CacheRequest previous;
            public Restore(CacheRequest request) { previous=Active; Active=request; }
            public void Dispose() { Active=previous; }
        }
        public IDisposable Activate() { return new Restore(this); }
    }
    public sealed class AutomationElementCollection : IEnumerable {
        readonly List<AutomationElement> elements=new List<AutomationElement>();
        internal AutomationElementCollection(N.IUIAutomationElementArray array) {
            for(int i=0;i<array.Length;i++)elements.Add(new AutomationElement(array.GetElement(i)));
        }
        public int Count { get { return elements.Count; } }
        public IEnumerator GetEnumerator() { return elements.GetEnumerator(); }
    }
    public sealed class AutomationElement {
        internal readonly N.IUIAutomationElement Native;
        internal AutomationElement(N.IUIAutomationElement native) { Native=native; }
        public const int NameProperty=30005, BoundingRectangleProperty=30001, IsOffscreenProperty=30022,
            IsEnabledProperty=30010, ControlTypeProperty=30003, IsScrollPatternAvailableProperty=30034;
        public static AutomationElement FromHandle(IntPtr handle) { return new AutomationElement(Client.Uia.ElementFromHandle(handle)); }
        public static AutomationElement FromPoint(Point point) { return new AutomationElement(Client.Uia.ElementFromPoint(new N.tagPOINT {x=(int)point.X,y=(int)point.Y})); }
        public static AutomationElement FocusedElement { get { var e=Client.Uia.GetFocusedElement(); return e==null?null:new AutomationElement(e); } }
        public ElementInfo Current { get { return new ElementInfo(Native,false); } }
        public ElementInfo Cached { get { return new ElementInfo(Native,true); } }
        public int[] GetRuntimeId() {
            var array=Native.GetRuntimeId(); var ids=new int[array.Length];
            for(int i=0;i<ids.Length;i++)ids[i]=Convert.ToInt32(array.GetValue(i));return ids;
        }
        public AutomationElementCollection FindAll(TreeScope scope,Condition condition) {
            var cache=CacheRequest.Active;
            return new AutomationElementCollection(cache==null?Native.FindAll((N.TreeScope)scope,condition.Native):
                Native.FindAllBuildCache((N.TreeScope)scope,condition.Native,cache.Native));
        }
        public void SetFocus() { Native.SetFocus(); }
        public bool TryGetCurrentPattern(int pattern,out object result) {
            result=null;
            try {
                object native=Native.GetCurrentPattern(pattern);if(native==null)return false;
                if(pattern==InvokePattern.Pattern) result=new InvokePattern((N.IUIAutomationInvokePattern)native);
                else if(pattern==ScrollPattern.Pattern) result=new ScrollPattern((N.IUIAutomationScrollPattern)native);
                return result!=null;
            } catch(System.Runtime.InteropServices.COMException) { return false; }
        }
        public override bool Equals(object value) { var other=value as AutomationElement;return other!=null && Client.Uia.CompareElements(Native,other.Native)!=0; }
        public override int GetHashCode() { return String.Join(".",GetRuntimeId()).GetHashCode(); }
    }
    public sealed class ElementInfo {
        readonly N.IUIAutomationElement native; readonly bool cached;
        internal ElementInfo(N.IUIAutomationElement element,bool cache) { native=element;cached=cache; }
        public string Name { get { return cached?native.CachedName:native.CurrentName; } }
        public bool IsOffscreen { get { return (cached?native.CachedIsOffscreen:native.CurrentIsOffscreen)!=0; } }
        public bool IsEnabled { get { return (cached?native.CachedIsEnabled:native.CurrentIsEnabled)!=0; } }
        public bool IsKeyboardFocusable { get { return (cached?native.CachedIsKeyboardFocusable:native.CurrentIsKeyboardFocusable)!=0; } }
        public ControlType ControlType { get { return ControlType.From(cached?native.CachedControlType:native.CurrentControlType); } }
        public Rect BoundingRectangle { get {
            var r=cached?native.CachedBoundingRectangle:native.CurrentBoundingRectangle;
            return new Rect(r.left,r.top,Math.Max(0,r.right-r.left),Math.Max(0,r.bottom-r.top));
        } }
    }
    public sealed class TreeWalker {
        public static TreeWalker RawViewWalker { get { return new TreeWalker(); } }
        public AutomationElement GetParent(AutomationElement element) {
            var parent=Client.Uia.RawViewWalker.GetParentElement(element.Native);return parent==null?null:new AutomationElement(parent);
        }
    }
    public sealed class InvokePattern {
        public const int Pattern=10000;
        readonly N.IUIAutomationInvokePattern native;
        internal InvokePattern(N.IUIAutomationInvokePattern value) { native=value; }
        public void Invoke() { native.Invoke(); }
    }
    public enum ScrollAmount { LargeDecrement=0, SmallDecrement=1, NoAmount=2, LargeIncrement=3, SmallIncrement=4 }
    public sealed class ScrollPattern {
        public const int Pattern=10004;
        readonly N.IUIAutomationScrollPattern native;
        internal ScrollPattern(N.IUIAutomationScrollPattern value) { native=value; }
        public ScrollPattern Current { get { return this; } }
        public bool VerticallyScrollable { get { return native.CurrentVerticallyScrollable!=0; } }
        public void Scroll(ScrollAmount horizontal,ScrollAmount vertical) { native.Scroll((N.ScrollAmount)horizontal,(N.ScrollAmount)vertical); }
    }
}
