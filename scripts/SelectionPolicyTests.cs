using System;
using System.Threading;
using RevitMcpAutomation;

class SelectionPolicyTests
{
    static void Check(bool value)
    {
        if (!value) throw new Exception("Unexpected selection control policy.");
    }

    static void Main()
    {
        foreach (var method in new[] { "automation_status", "automation_open_document",
            "automation_shutdown", "automation_hifc", "other", null })
            Check(!SelectionPolicy.Allows(false, method));
        Check(SelectionPolicy.Allows(false, "automation_work_selection"));
        Check(SelectionPolicy.Allows(false, "automation_transport_status"));
        Check(SelectionPolicy.Allows(true, "automation_open_document"));
        Check(SelectionPolicy.Allows(true, "automation_hifc"));
        using (var done = new ManualResetEventSlim())
        {
            int wakes = 0;
            Check(SelectionPolicy.Wait(done, () => { ++wakes; done.Set(); }, 1000));
            Check(wakes == 1);
            Check(SelectionPolicy.Wait(done, () => ++wakes, 1000) && wakes == 1);
            done.Reset();
            Check(!SelectionPolicy.Wait(done, () => ++wakes, 50));
        }
        Console.WriteLine("PASS interactive allowlist, pending read wake, fast reply, timeout");
    }
}
