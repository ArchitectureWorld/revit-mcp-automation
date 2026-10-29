using System;
using System.Text.RegularExpressions;

namespace RevitMcpAutomation
{
    public static class DialogPolicy
    {
        public static bool Sensitive(string text)
        {
            return Regex.IsMatch(text ?? "", @"删除|移除|清空|清除|重置|替换|擦除|覆盖|丢弃|放弃|未保存|不可撤销|同步|中心文件|卸载|登录|密码|验证|证书|签名|信任|许可|delete|remove|clear|reset|replace|erase|purge|overwrite|discard|unsaved|irrevers|synchron|central model|unload|sign.?in|log.?in|password|authentic|certificate|unsigned|license", RegexOptions.IgnoreCase);
        }

        public static int? Choose(string kind, string id, string message, int messageBoxType)
        {
            if (id == "TaskDialog_Unresolved_References" &&
                Regex.IsMatch(message ?? "", @"(找不到|无法读取).*(参照|链接)|(cannot.*(find|read)|missing|unresolved).*(reference|link)", RegexOptions.IgnoreCase) &&
                !Sensitive(message)) return 1002;
            if (id == "TaskDialog_Project_Not_Saved_Recently" &&
                Regex.IsMatch(message ?? "", @"最近.*保存|not.*saved.*recently", RegexOptions.IgnoreCase)) return 2;
            if (kind == "MessageBox" && (messageBoxType & 15) == 0 && !Sensitive(message)) return 1;
            return null;
        }
    }
}
