using System;
using System.Diagnostics;
using System.Threading;

namespace RevitMcpAutomation
{
    internal static class SelectionPolicy
    {
        public static bool Allows(bool managed, string method)
        {
            return managed || method == "automation_work_selection" || method == "automation_transport_status";
        }

        // A background Revit may stop pumping external events until the next
        // UI message. Request a dispatcher turn only while a read is pending.
        public static bool Wait(ManualResetEventSlim done, Action wake, int timeoutMs)
        {
            var timer = Stopwatch.StartNew();
            int remaining = timeoutMs;
            while (remaining > 0)
            {
                if (done.Wait(Math.Min(remaining, 180))) return true;
                remaining = timeoutMs - (int)timer.ElapsedMilliseconds;
                if (remaining > 0) wake();
            }
            return done.IsSet;
        }
    }
}
