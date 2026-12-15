// 本地隔离测试窗口：按钮只写测试结果文件，绝不执行授权、网络访问或外部命令。
using System;
using System.IO;
using System.Text;
using System.Drawing;
using System.Windows.Forms;
// 模拟 Electron：设置焦点的调用先返回，随后消息循环才更新真实焦点。
public sealed class DelayedFocusButton : Button {
    protected override AccessibleObject CreateAccessibilityInstance() { return new DelayedAccessible(this); }
    sealed class DelayedAccessible : Control.ControlAccessibleObject {
        readonly DelayedFocusButton button;
        public DelayedAccessible(DelayedFocusButton owner) : base(owner) { button=owner; }
        public override AccessibleRole Role { get {return AccessibleRole.PushButton;} }
        public override string DefaultAction { get {return "Press";} }
        public override void DoDefaultAction() {button.PerformClick();}
        public override void Select(AccessibleSelection flags) {
            if ((flags & AccessibleSelection.TakeFocus)==0) { base.Select(flags); return; }
            button.BeginInvoke((Action)(() => {
                var delay=new Timer {Interval=60};
                delay.Tick+=(sender,e)=>{delay.Stop();delay.Dispose();button.Focus();};delay.Start();
            }));
        }
    }
}
public static class AiMicroWorkBuddyFixture {
    [STAThread] public static void Main(string[] args) {
        if(args.Length<1)return;
        bool question=args.Length>1 && args[1].StartsWith("question");
        Application.EnableVisualStyles();
        Application.ThreadException+=(sender,e)=>{File.WriteAllText(args[0]+".error",e.Exception.ToString());Application.Exit();};
        var form=new Form { Text="AI Micro 本地模拟面板（不会执行任何权限操作）", ClientSize=new Size(660,300), StartPosition=FormStartPosition.CenterScreen };
        int focus=0,invoked=0,count=0;
        Action save=()=>File.WriteAllText(args[0],"{\"window\":"+form.Handle.ToInt64()+",\"focus\":"+focus+",\"invoked\":"+invoked+",\"count\":"+count+"}",new UTF8Encoding(false));
        string[] labels={"1 允许","2 本次会话内始终允许","3 拒绝"};
        if(question) {
            form.ClientSize=new Size(660,390);
            form.Controls.Add(new Label {Text="请选择一个模拟答案",Bounds=new Rectangle(30,82,300,20)});
            string[] nav={"上一题","下一题","全部跳过"};
            for(int i=0;i<nav.Length;i++) form.Controls.Add(new Button {Text=nav[i],AccessibleName=nav[i],Bounds=new Rectangle(520+i*32,80,28,24)});
            var input=new TextBox {AccessibleName="其他（输入你的答案）",Bounds=new Rectangle(60,290,550,24)};
            input.Enter+=(sender,e)=>{focus=5;save();};
            form.Controls.Add(input);
            labels=new[]{"1 示例一","2 示例二","3 示例三","4 示例四"};
        } else {
            form.Controls.Add(new Label {Text="正在尝试访问HTTP地址：本地模拟，不会访问网络",Bounds=new Rectangle(30,35,590,24)});
            form.Controls.Add(new Label {Text="当前命令：MOCK（测试按钮只记录编号）",Bounds=new Rectangle(30,80,590,26)});
        }
        for(int i=0;i<labels.Length;i++) {
            int index=i+1; var button=new DelayedFocusButton {Text=labels[i],Bounds=new Rectangle(20,120+i*40,600,40)};
            button.Enter+=(sender,e)=>{focus=index;save();};
            button.Click+=(sender,e)=>{invoked=index;count++;save();};form.Controls.Add(button);
        }
        form.Shown+=(sender,e)=>{form.Activate();save();};
        Application.Run(form);
    }
}
