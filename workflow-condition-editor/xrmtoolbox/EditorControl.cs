using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Net.Http;
using System.Reflection;
using System.Threading.Tasks;
using System.Windows.Forms;
using McTools.Xrm.Connection;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using IOrganizationService = Microsoft.Xrm.Sdk.IOrganizationService;
using Label = System.Windows.Forms.Label;
using XrmToolBox.Extensibility;

namespace Afterglow.WorkflowConditions
{
    /// <summary>
    /// Hosts the editor page (embedded from ../src) in WebView2 and runs its Web API calls
    /// over the XrmToolBox connection, so the page never needs a browser sign-in.
    /// </summary>
    public class EditorControl : PluginControlBase
    {
        private const string Host = "afterglow.local";
        private const string StartUrl = "https://" + Host + "/editor.html?host=xrmtoolbox";

        private readonly WebView2 webView;
        private readonly Label message;
        private bool started;

        public EditorControl()
        {
            webView = new WebView2 { Dock = DockStyle.Fill, Visible = false };
            message = new Label
            {
                Dock = DockStyle.Fill,
                TextAlign = System.Drawing.ContentAlignment.MiddleCenter,
                Text = "Connect to an environment to start.",
            };
            Controls.Add(webView);
            Controls.Add(message);
            Load += (s, e) => ExecuteMethod(Start);
        }

        public override void UpdateConnection(IOrganizationService newService, ConnectionDetail detail, string actionName, object parameter)
        {
            base.UpdateConnection(newService, detail, actionName, parameter);
            // A different environment: start over so nothing from the old one is kept.
            if (started && webView.CoreWebView2 != null) webView.CoreWebView2.Navigate(StartUrl);
        }

        private async void Start()
        {
            if (started) return;
            started = true;
            try
            {
                var root = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Afterglow", "WorkflowConditions");
                var web = ExtractPage(Path.Combine(root, "web"));
                var env = await CoreWebView2Environment.CreateAsync(null, Path.Combine(root, "WebView2"));
                await webView.EnsureCoreWebView2Async(env);

                var core = webView.CoreWebView2;
                core.SetVirtualHostNameToFolderMapping(Host, web, CoreWebView2HostResourceAccessKind.DenyCors);
                core.Settings.AreDevToolsEnabled = true; // F12, for testing
                core.Settings.IsStatusBarEnabled = false;
                core.NavigationStarting += (s, e) =>
                {
                    if (!e.Uri.StartsWith("https://" + Host + "/", StringComparison.OrdinalIgnoreCase)) e.Cancel = true;
                };
                core.NewWindowRequested += (s, e) => e.Handled = true;
                core.WebMessageReceived += OnWebMessage;

                message.Visible = false;
                webView.Visible = true;
                core.Navigate(StartUrl);
            }
            catch (Exception ex)
            {
                started = false;
                message.Text = "The editor couldn't start: " + ex.Message +
                    Environment.NewLine + "It needs the Microsoft Edge WebView2 Runtime, which comes with Windows 10 and 11.";
            }
        }

        /// <summary>Writes the embedded page to a folder for WebView2 to serve. Returns the folder.</summary>
        private static string ExtractPage(string folder)
        {
            var assembly = Assembly.GetExecutingAssembly();
            var version = assembly.GetName().Version.ToString();
            var target = Path.Combine(folder, version + "-" + File.GetLastWriteTimeUtc(assembly.Location).Ticks);
            foreach (var name in assembly.GetManifestResourceNames().Where(n => n.StartsWith("web/", StringComparison.Ordinal)))
            {
                var relative = name.Substring(4).Replace('\\', '/').Split('/');
                var file = Path.Combine(new[] { target }.Concat(relative).ToArray());
                Directory.CreateDirectory(Path.GetDirectoryName(file));
                using (var input = assembly.GetManifestResourceStream(name))
                using (var output = File.Create(file))
                {
                    input.CopyTo(output);
                }
            }
            return target;
        }

        private void OnWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            var json = e.WebMessageAsJson;
            WebApiBridge.Request request;
            try
            {
                request = WebApiBridge.Parse(json);
            }
            catch (ArgumentException ex)
            {
                webView.CoreWebView2.PostWebMessageAsJson(WebApiBridge.ReplyToUnreadable(json, ex.Message));
                return;
            }

            Task.Run(() => Execute(request)).ContinueWith(t =>
            {
                var result = t.IsFaulted
                    ? new WebApiBridge.Result { Status = 0, Error = t.Exception.GetBaseException().Message }
                    : t.Result;
                var reply = WebApiBridge.Reply(request.Id, result);
                BeginInvoke((Action)(() => webView.CoreWebView2?.PostWebMessageAsJson(reply)));
            });
        }

        private WebApiBridge.Result Execute(WebApiBridge.Request request)
        {
            var client = ConnectionDetail?.ServiceClient;
            if (client == null || !client.IsReady) return new WebApiBridge.Result { Status = 0, Error = "Not connected. Connect to an environment in XrmToolBox." };

            var headers = new Dictionary<string, List<string>>();
            if (request.Method == HttpMethod.Get)
                headers["Prefer"] = new List<string> { "odata.include-annotations=\"OData.Community.Display.V1.FormattedValue\"" };
            else
                headers["If-Match"] = new List<string> { "*" };

            using (var response = client.ExecuteCrmWebRequest(request.Method, request.Path, request.Body ?? "", headers, "application/json"))
            {
                if (response == null)
                    return new WebApiBridge.Result { Status = 0, Error = client.LastCrmError ?? "The request failed." };
                return new WebApiBridge.Result
                {
                    Status = (int)response.StatusCode,
                    Body = response.Content == null ? "" : response.Content.ReadAsStringAsync().GetAwaiter().GetResult(),
                };
            }
        }
    }
}
