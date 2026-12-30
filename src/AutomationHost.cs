using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Threading;
using Autodesk.Revit.DB;
using Autodesk.Revit.DB.Events;
using Autodesk.Revit.UI;
using Autodesk.Revit.UI.Events;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

[assembly: AssemblyVersion("1.2.0.0")]

namespace RevitMcpAutomation
{
    public sealed class AutomationHost : IExternalApplication
    {
        private string _root, _session, _token, _readyPath;
        private bool _managed;
        private UIApplication _ui;
        private object _service;
        private MethodInfo _dispatch;
        private TcpListener _listener;
        private volatile bool _running;
        private ExternalEvent _controlEvent;
        private System.Windows.Threading.Dispatcher _dispatcher;
        private int _wakePending;

        private void WakeSelection()
        {
            // Never activate a window or access the Revit API outside its
            // external event. At most one dispatcher pulse may be outstanding.
            if (!_running || _dispatcher.HasShutdownStarted ||
                Interlocked.Exchange(ref _wakePending, 1) != 0) return;
            _dispatcher.BeginInvoke(new Action(() => Interlocked.Exchange(ref _wakePending, 0)));
        }
        private readonly WorkSelection _selection = new WorkSelection();
        private JObject _lastDialog;
        private bool _dialogAwaitingIdle;
        private readonly ConcurrentQueue<ControlWork> _controls = new ConcurrentQueue<ControlWork>();

        public Result OnStartup(UIControlledApplication application)
        {
            _root = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location), "..", ".."));
            var baseline = Path.Combine(_root, "evidence", "protected-baseline.json");
            if (File.Exists(baseline))
            {
                var protectedState = JObject.Parse(File.ReadAllText(baseline));
                if (protectedState["processes"].Any(x => (int)x["pid"] == Process.GetCurrentProcess().Id &&
                    Math.Abs((Process.GetCurrentProcess().StartTime.ToUniversalTime() - DateTime.Parse((string)x["createdUtc"]).ToUniversalTime()).TotalSeconds) < 2))
                {
                    Log("Protected pre-existing process skipped; no events or bridge initialized.");
                    return Result.Succeeded;
                }
            }
            _session = Environment.GetEnvironmentVariable("REVIT_MCP_AUTOMATION_SESSION");
            _managed = !String.IsNullOrWhiteSpace(_session);
            if (!_managed) _session = "interactive-" + Process.GetCurrentProcess().Id;
            _token = _managed ? Environment.GetEnvironmentVariable("REVIT_MCP_AUTOMATION_TOKEN") : Guid.NewGuid().ToString("N");
            _readyPath = Path.Combine(_root, "state", _managed ? "ready" : "interactive", _session + ".json");
            Directory.CreateDirectory(Path.GetDirectoryName(_readyPath));
            Directory.CreateDirectory(Path.Combine(_root, "logs"));
            _dispatcher = System.Windows.Threading.Dispatcher.CurrentDispatcher;
            _controlEvent = ExternalEvent.Create(new ControlHandler(this));
            if (_managed) {
                Directory.CreateDirectory(Path.Combine(_root, "dialogs"));
                application.DialogBoxShowing += OnDialog;
            }
            application.Idling += OnIdle;
            application.ControlledApplication.ApplicationInitialized += OnInitialized;
            Log("Startup registered; managed=" + _managed + "; PID=" + Process.GetCurrentProcess().Id);
            return Result.Succeeded;
        }

        private void OnInitialized(object sender, ApplicationInitializedEventArgs args)
        {
            try
            {
                if (_managed && String.IsNullOrWhiteSpace(_token)) throw new InvalidOperationException("Managed session has no authentication token.");
                _ui = new UIApplication((Autodesk.Revit.ApplicationServices.Application)sender);
                if (_ui.Application.VersionNumber != "2020") throw new InvalidOperationException("This build requires Revit 2020.");
                var settings = JObject.Parse(File.ReadAllText(Path.Combine(_root, "settings.json")));
                var plugin = Assembly.LoadFrom((string)settings["pluginDll"]);
                var type = plugin.GetType("revit_mcp_plugin.Core.SocketService", true);
                _service = type.GetProperty("Instance").GetValue(null, null);
                type.GetMethod("Initialize").Invoke(_service, new object[] { _ui });
                _dispatch = type.GetMethod("ProcessJsonRPCRequest", BindingFlags.Instance | BindingFlags.NonPublic);
                if (_dispatch == null) throw new MissingMethodException("Installed MCP plugin does not expose the expected command dispatcher.");
                // Initialize the existing command set, but never start its fixed-port 8080 listener.
                if (_managed) EnsureFixture();
                _listener = new TcpListener(IPAddress.Loopback, 0);
                _listener.Start();
                _running = true;
                var state = new JObject {
                    ["pid"] = Process.GetCurrentProcess().Id,
                    ["port"] = ((IPEndPoint)_listener.LocalEndpoint).Port,
                    ["session"] = _session,
                    ["token"] = _token,
                    ["managed"] = _managed,
                    ["version"] = _ui.Application.VersionNumber,
                    ["startedUtc"] = Process.GetCurrentProcess().StartTime.ToUniversalTime().ToString("o")
                };
                AtomicWrite(_readyPath, state.ToString());
                new Thread(Listen) { IsBackground = true, Name = "Revit MCP isolated bridge" }.Start();
                Log("Ready on 127.0.0.1:" + state["port"] + "; fixture=" + (_ui.ActiveUIDocument == null ? "none" : _ui.ActiveUIDocument.Document.Title));
            }
            catch (Exception error)
            {
                var message = error.GetBaseException().ToString();
                Log("Startup failed: " + message);
                AtomicWrite(_readyPath, new JObject { ["error"] = message, ["session"] = _session }.ToString());
            }
        }

        private void EnsureFixture()
        {
            var fixture = Path.Combine(_root, "fixtures", "Automation-Test.rvt");
            Directory.CreateDirectory(Path.GetDirectoryName(fixture));
            if (!File.Exists(fixture))
            {
                using (var document = _ui.Application.NewProjectDocument(UnitSystem.Metric))
                {
                    using (var transaction = new Transaction(document, "Create isolated MCP test fixture"))
                    {
                        transaction.Start();
                        var level = Level.Create(document, 0);
                        level.Name = "Automation-Test-Level";
                        var family = new FilteredElementCollector(document).OfClass(typeof(ViewFamilyType)).Cast<ViewFamilyType>().First(x => x.ViewFamily == ViewFamily.ThreeDimensional);
                        var view = View3D.CreateIsometric(document, family.Id);
                        view.Name = "Automation-Test-3D";
                        document.ProjectInformation.Name = "MCP 自动化隔离测试";
                        transaction.Commit();
                    }
                    document.SaveAs(fixture, new SaveAsOptions { OverwriteExistingFile = false });
                    document.Close(false);
                }
            }
            _ui.OpenAndActivateDocument(fixture);
            var targetView = new FilteredElementCollector(_ui.ActiveUIDocument.Document).OfClass(typeof(View3D)).Cast<View3D>().FirstOrDefault(x => x.Name == "Automation-Test-3D");
            if (targetView != null) _ui.ActiveUIDocument.ActiveView = targetView;
        }

        private void OnDialog(object sender, DialogBoxShowingEventArgs args)
        {
            var task = args as TaskDialogShowingEventArgs;
            var box = args as MessageBoxShowingEventArgs;
            string kind = task != null ? "TaskDialog" : box != null ? "MessageBox" : "DialogBox";
            string message = task != null ? task.Message : box != null ? box.Message : "";
            var decision = DialogPolicy.Choose(kind, args.DialogId, message, box == null ? -1 : box.DialogType);
            bool accepted = decision.HasValue && args.OverrideResult(decision.Value);
            _lastDialog = new JObject {
                ["id"] = Guid.NewGuid().ToString("N"), ["pid"] = Process.GetCurrentProcess().Id,
                ["utc"] = DateTime.UtcNow.ToString("o"), ["dialogId"] = args.DialogId,
                ["kind"] = kind, ["message"] = message,
                ["status"] = accepted ? "auto_handled" : "shown",
                ["result"] = accepted ? (JToken)decision.Value : JValue.CreateNull()
            };
            _dialogAwaitingIdle = !accepted;
            WriteDialog(_lastDialog);
        }

        private void OnIdle(object sender, IdlingEventArgs args)
        {
            if (_ui != null) _selection.Observe(_ui);
            if (!_dialogAwaitingIdle || _lastDialog == null) return;
            _dialogAwaitingIdle = false;
            _lastDialog["status"] = "closed";
            _lastDialog["closedUtc"] = DateTime.UtcNow.ToString("o");
            WriteDialog(_lastDialog);
        }

        private void WriteDialog(JObject entry)
        {
            try {
                string directory = Path.Combine(_root, "dialogs");
                string process = Process.GetCurrentProcess().Id.ToString();
                AtomicWrite(Path.Combine(directory, "current-" + process + ".json"), entry.ToString());
                File.AppendAllText(Path.Combine(directory, process + ".jsonl"), entry.ToString(Formatting.None) + Environment.NewLine, new UTF8Encoding(false));
            } catch (Exception error) { Log("Dialog audit error: " + error.Message); }
        }

        private void Listen()
        {
            while (_running)
            {
                try
                {
                    var client = _listener.AcceptTcpClient();
                    ThreadPool.QueueUserWorkItem(_ => {
                        try { Handle(client); }
                        catch (Exception error) { Log("Disconnected client: " + error.GetBaseException().Message); }
                    });
                }
                catch (SocketException) { if (_running) Log("Listener stopped unexpectedly."); }
                catch (ObjectDisposedException) { break; }
            }
        }

        private void Handle(TcpClient client)
        {
            using (client)
            {
                client.ReceiveTimeout = 150000;
                client.SendTimeout = 30000;
                using (var stream = client.GetStream())
                using (var reader = new StreamReader(stream, new UTF8Encoding(false)))
                using (var writer = new StreamWriter(stream, new UTF8Encoding(false)) { AutoFlush = true })
                {
                    JToken id = null;
                    try
                    {
                        var line = reader.ReadLine();
                        if (line == null || line.Length > 8 * 1024 * 1024) throw new InvalidOperationException("Invalid request size.");
                        var envelope = JObject.Parse(line);
                        var request = (JObject)envelope["request"];
                        id = request == null ? null : request["id"];
                        if (!String.Equals((string)envelope["token"], _token, StringComparison.Ordinal)) throw new UnauthorizedAccessException("Worker authentication failed.");
                        var method = (string)request["method"];
                        if (!SelectionPolicy.Allows(_managed, method))
                            throw new InvalidOperationException("Interactive Revit is read-only.");
                        JObject response;
                        if (method == "automation_transport_status")
                        {
                            response = new JObject { ["jsonrpc"] = "2.0", ["id"] = id, ["result"] = new JObject {
                                ["pid"] = Process.GetCurrentProcess().Id, ["session"] = _session,
                                ["managed"] = _managed, ["version"] = "2020",
                                ["startedUtc"] = Process.GetCurrentProcess().StartTime.ToUniversalTime().ToString("o")
                            }};
                        }
                        else if (method != null && method.StartsWith("automation_", StringComparison.Ordinal))
                        {
                            var work = new ControlWork { Method = method, Parameters = request["params"] as JObject ?? new JObject() };
                            _controls.Enqueue(work);
                            var raised = _controlEvent.Raise();
                            if (raised == ExternalEventRequest.Denied || raised == ExternalEventRequest.TimedOut)
                            {
                                work.Cancelled = true;
                                throw new InvalidOperationException("Revit rejected the automation event.");
                            }
                            bool longWrite = method == "automation_hifc" &&
                                new[] { "apply", "export_ifc", "export_workbook" }.Contains((string)work.Parameters["command"]);
                            bool completed = method == "automation_work_selection"
                                ? SelectionPolicy.Wait(work.Done, WakeSelection, 15000)
                                : method == "automation_hifc" || method == "automation_status"
                                    ? SelectionPolicy.Wait(work.Done, WakeSelection, longWrite ? 1200000 : 120000)
                                    : work.Done.Wait(120000);
                            if (!completed) { work.Cancelled = true; throw new TimeoutException(longWrite ? "No final Revit result. Inspect the original write before retrying." :
                                "Revit main thread is busy; this control request was cancelled."); }
                            if (work.Error != null) throw work.Error;
                            response = new JObject { ["jsonrpc"] = "2.0", ["id"] = id, ["result"] = work.Result };
                        }
                        else
                        {
                            var json = (string)_dispatch.Invoke(_service, new object[] { request.ToString(Formatting.None) });
                            response = JObject.Parse(json);
                        }
                        writer.WriteLine(response.ToString(Formatting.None));
                    }
                    catch (Exception error)
                    {
                        try { writer.WriteLine(new JObject { ["jsonrpc"] = "2.0", ["id"] = id, ["error"] = new JObject { ["code"] = -32000, ["message"] = error.GetBaseException().Message } }.ToString(Formatting.None)); }
                        catch (IOException) { }
                        Log("Request error: " + error.GetBaseException().Message);
                    }
                }
            }
        }

        private JObject RunControl(UIApplication app, ControlWork work)
        {
            var doc = app.ActiveUIDocument == null ? null : app.ActiveUIDocument.Document;
            if (work.Method == "automation_work_selection")
                return new JObject {
                    ["pid"] = Process.GetCurrentProcess().Id, ["session"] = _session,
                    ["managed"] = _managed, ["version"] = app.Application.VersionNumber,
                    ["startedUtc"] = Process.GetCurrentProcess().StartTime.ToUniversalTime().ToString("o"),
                    ["frame"] = _selection.Read(app)
                };
            if (work.Method == "automation_hifc")
            {
                if (!_managed || (string)work.Parameters["session"] != _session ||
                    (int?)work.Parameters["pid"] != Process.GetCurrentProcess().Id)
                    throw new InvalidOperationException("H-IFC requires the bound managed session.");
                var command = (string)work.Parameters["command"];
                if (command != "capabilities" && command != "contract")
                {
                    var fixture = Path.GetFullPath(Path.Combine(_root, "fixtures", "Automation-Test.rvt"));
                    if (doc == null || String.Equals(doc.PathName, fixture, StringComparison.OrdinalIgnoreCase) ||
                        app.Application.Documents.Cast<Document>().Any(d => !d.IsLinked && !d.IsFamilyDocument &&
                            !d.Equals(doc) && !String.Equals(d.PathName, fixture, StringComparison.OrdinalIgnoreCase)))
                        throw new InvalidOperationException("H-IFC requires one bound project in this managed instance.");
                }
                var plugin = AppDomain.CurrentDomain.GetAssemblies().SingleOrDefault(a => a.GetName().Name == "Hifc.V1.Revit");
                var api = plugin?.GetType("Hifc.Revit.AutomationApi")?.GetMethod("Execute",
                    BindingFlags.Public | BindingFlags.Static, null, new[] { typeof(Document), typeof(string) }, null);
                if (api == null) throw new InvalidOperationException("Load H-IFC 0.5.0 or later in this managed session.");
                var request = work.Parameters.ToString(Formatting.None);
                var reply = (string)api.Invoke(null, new object[] { doc, request });
                return JObject.Parse(reply);
            }
            if (work.Method == "automation_status")
                return new JObject {
                    ["pid"] = Process.GetCurrentProcess().Id, ["session"] = _session, ["managed"] = _managed,
                    ["version"] = app.Application.VersionNumber,
                    ["documentTitle"] = doc == null ? null : doc.Title,
                    ["documentPath"] = doc == null ? null : doc.PathName,
                    ["projectUniqueId"] = doc == null || doc.IsFamilyDocument ? null : doc.ProjectInformation.UniqueId,
                    ["documents"] = new JArray(app.Application.Documents.Cast<Document>()
                        .Where(d => !d.IsLinked && !d.IsFamilyDocument).Select(d => new JObject {
                            ["path"] = d.PathName, ["projectUniqueId"] = d.ProjectInformation.UniqueId,
                            ["isModified"] = d.IsModified, ["isReadOnly"] = d.IsReadOnly, ["active"] = d.Equals(doc)
                        })),
                    ["isModified"] = doc != null && doc.IsModified,
                    ["viewName"] = app.ActiveUIDocument == null ? null : app.ActiveUIDocument.ActiveView.Name,
                    ["viewId"] = app.ActiveUIDocument == null ? -1 : app.ActiveUIDocument.ActiveView.Id.IntegerValue
                };
            if (work.Method == "automation_open_document")
            {
                var file = (string)work.Parameters["path"];
                if (String.IsNullOrWhiteSpace(file) || !Path.IsPathRooted(file) || !File.Exists(file)) throw new ArgumentException("Supply an existing absolute Revit model path.");
                var extension = Path.GetExtension(file).ToLowerInvariant();
                if (extension != ".rvt" && extension != ".rfa") throw new ArgumentException("Only RVT/RFA models can be opened.");
                app.OpenAndActivateDocument(Path.GetFullPath(file));
                return RunControl(app, new ControlWork { Method = "automation_status" });
            }
            if (work.Method == "automation_shutdown")
            {
                if (!_managed) throw new InvalidOperationException("Only a managed automation session may be closed.");
                var fixture = Path.GetFullPath(Path.Combine(_root, "fixtures", "Automation-Test.rvt"));
                foreach (Document document in app.Application.Documents)
                {
                    if (document.IsLinked) continue;
                    if (document.IsModified) throw new InvalidOperationException("Refusing to close Revit with unsaved changes.");
                    if (!String.Equals(document.PathName, fixture, StringComparison.OrdinalIgnoreCase)) throw new InvalidOperationException("Refusing to close Revit while a non-test model is open.");
                }
                app.PostCommand(RevitCommandId.LookupPostableCommandId(PostableCommand.ExitRevit));
                return new JObject { ["shutdownRequested"] = true, ["pid"] = Process.GetCurrentProcess().Id };
            }
            throw new ArgumentException("Unknown automation control command.");
        }

        public Result OnShutdown(UIControlledApplication application)
        {
            _running = false;
            if (_listener != null) _listener.Stop();
            if (_controlEvent != null) _controlEvent.Dispose();
            application.ControlledApplication.ApplicationInitialized -= OnInitialized;
            application.Idling -= OnIdle;
            if (_managed) application.DialogBoxShowing -= OnDialog;
            if (_readyPath != null && File.Exists(_readyPath)) File.Delete(_readyPath);
            Log("Shutdown completed.");
            return Result.Succeeded;
        }

        private static void AtomicWrite(string file, string text)
        {
            var temp = file + ".tmp";
            File.WriteAllText(temp, text, new UTF8Encoding(false));
            if (File.Exists(file)) File.Delete(file);
            File.Move(temp, file);
        }
        private void Log(string message)
        {
            try { File.AppendAllText(Path.Combine(_root, "logs", Process.GetCurrentProcess().Id + ".log"), DateTime.UtcNow.ToString("o") + " " + message + Environment.NewLine); }
            catch { }
        }
        private sealed class ControlWork
        {
            public string Method;
            public JObject Parameters;
            public JObject Result;
            public Exception Error;
            public volatile bool Cancelled;
            public readonly ManualResetEventSlim Done = new ManualResetEventSlim(false);
        }
        private sealed class ControlHandler : IExternalEventHandler
        {
            private readonly AutomationHost _owner;
            public ControlHandler(AutomationHost owner) { _owner = owner; }
            public string GetName() { return "Revit MCP isolated automation controls"; }
            public void Execute(UIApplication app)
            {
                ControlWork work;
                while (_owner._controls.TryDequeue(out work))
                {
                    if (!work.Cancelled)
                    {
                        try { work.Result = _owner.RunControl(app, work); }
                        catch (Exception error) { work.Error = error; }
                    }
                    work.Done.Set();
                }
            }
        }
    }
}
