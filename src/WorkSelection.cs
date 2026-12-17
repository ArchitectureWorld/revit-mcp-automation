using System;
using System.IO;
using System.Linq;
using System.Globalization;
using Autodesk.Revit.DB;
using Autodesk.Revit.UI;
using Newtonsoft.Json.Linq;

namespace RevitMcpAutomation
{
    // Access only on the Revit UI thread. Store no paths or document content on disk.
    internal sealed class WorkSelection
    {
        private readonly string instance = "revit-" + Guid.NewGuid().ToString("N");
        private Document owner;
        private string documentRef, fileName, previous;
        private int viewId;
        private long sequence, revision, sampled;

        public void Observe(UIApplication app)
        {
            if (DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - sampled >= 500) Read(app);
        }

        public JObject Read(UIApplication app)
        {
            try
            {
                sampled = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
                var active = app.ActiveUIDocument;
                var doc = active == null ? null : active.Document;
                var view = active == null ? null : active.ActiveView;
                if (doc == null || !doc.IsValidObject || doc.IsFamilyDocument || doc.IsLinked ||
                    view == null || view.IsTemplate || !(view is View3D || view is ViewPlan || view is ViewSection))
                    return Reset();
                var name = String.IsNullOrEmpty(doc.PathName) ? null : Path.GetFileName(doc.PathName);
                if (name != null && !name.EndsWith(".rvt", StringComparison.OrdinalIgnoreCase)) return Reset();
                var ids = active.Selection.GetElementIds();
                if (ids == null || ids.Count > 200) return Reset();
                foreach (var id in ids)
                {
                    var e = doc.GetElement(id);
                    if (id.IntegerValue <= 0 || e == null || e is ElementType || e is RevitLinkInstance ||
                        e is ImportInstance || e.Category == null || e.Category.CategoryType != CategoryType.Model)
                        return Reset();
                }
                if (owner == null || !owner.IsValidObject || !doc.Equals(owner) || view.Id.IntegerValue != viewId || name != fileName)
                {
                    owner = doc;
                    viewId = view.Id.IntegerValue;
                    fileName = name;
                    documentRef = "doc-" + Guid.NewGuid().ToString("N");
                    previous = null;
                }
                var refs = ids.OrderBy(id => id.IntegerValue).Select(id => id.IntegerValue.ToString(CultureInfo.InvariantCulture)).ToArray();
                var key = String.Join(",", refs);
                if (key != previous) { previous = key; ++revision; }
                return new JObject {
                    ["schema"]="native-selection/1", ["scope"]="element-ids", ["capturedAtMs"]=sampled,
                    ["sequence"]=++sequence,
                    ["target"]=new JObject { ["appRef"]="revit", ["instanceRef"]=instance, ["documentRef"]=documentRef, ["documentName"]=fileName },
                    ["ctx"]=new JObject { ["selectionRevision"]=revision, ["objectRefs"]=new JArray(refs) }
                };
            }
            catch { return Reset(); }
        }

        private JObject Reset()
        {
            owner = null;
            previous = null;
            return null;
        }
    }
}
