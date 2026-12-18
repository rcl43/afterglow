using System.ComponentModel.Composition;
using XrmToolBox.Extensibility;
using XrmToolBox.Extensibility.Interfaces;

namespace Afterglow.WorkflowConditions
{
    [Export(typeof(IXrmToolBoxPlugin)),
     ExportMetadata("Name", "Afterglow Workflow Conditions"),
     ExportMetadata("Description", "Edit classic workflow check and wait conditions and the Record fields change list, without the XSLT-based designer dialogs."),
     ExportMetadata("SmallImageBase64", Icons.Small),
     ExportMetadata("BigImageBase64", Icons.Big),
     ExportMetadata("BackgroundColor", "White"),
     ExportMetadata("PrimaryFontColor", "#242424"),
     ExportMetadata("SecondaryFontColor", "#616161")]
    public class Plugin : PluginBase
    {
        public override IXrmToolBoxPluginControl GetControl() => new EditorControl();
    }
}
