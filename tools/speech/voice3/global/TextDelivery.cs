using System;
using System.Runtime.InteropServices;
using System.Text;

namespace MoraiVoice {
    // 64-bit INPUT layout. Each packet contains only a Unicode character,
    // never VK_RETURN, a command chord or a clipboard operation.
    internal static class TextDelivery {
        [StructLayout(LayoutKind.Explicit, Size=40)]
        struct Key {
            [FieldOffset(0)] public int type;
            [FieldOffset(10)] public ushort code;
            [FieldOffset(12)] public int flags;
        }
        [DllImport("user32.dll")]
        static extern uint SendInput(uint n,Key[] keys,int size);
        [DllImport("user32.dll")]
        static extern short GetAsyncKeyState(int key);
        internal static bool Modifiers() {
            foreach(int code in new[]{0x10,0x11,0x12,0x5b,0x5c,0x1b})
                if(GetAsyncKeyState(code)<0)return true;
            return false;
        }
        internal static string SafeText(string text) {
            if(String.IsNullOrWhiteSpace(text) || text.Length>20000)return String.Empty;
            var result=new StringBuilder();
            foreach(char c in text.Replace("\r\n","\n").Replace('\r','\n')) {
                if(c=='\t')result.Append(' ');
                else if(c=='\n' || !Char.IsControl(c))result.Append(c);
            }
            return result.ToString().Trim();
        }
        internal enum Result { Sent, Moved, Unknown }
        internal static Result Commit(Target target,string content) {
            if(content.Length==0 || !target.Foreground() || Modifiers())return Result.Moved;
            if(target.Native) {
                string message=content.Replace("\n",target.Multi?"\r\n":" ");
                return target.ReplaceSelection(message)?Result.Sent:Result.Unknown;
            }
            // A literal line separator preserves document layout in Chromium
            // without an Enter key event that could submit a chat.
            content=content.Replace('\n','\u2028');
            var buffer=new Key[content.Length*2];
            int i=0;
            foreach(char c in content) {
                buffer[i++]=new Key {type=1,code=c,flags=4};
                buffer[i++]=new Key {type=1,code=c,flags=6};
            }
            if(!target.Foreground() || Modifiers())return Result.Moved;
            uint sent=SendInput((uint)i,buffer,40);
            return sent==i?Result.Sent:sent==0?Result.Moved:Result.Unknown;
        }
    }
}
