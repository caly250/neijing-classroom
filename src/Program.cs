using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace NeijingClassroom
{
    public class MainForm : Form
    {
        private readonly WebView2 _webView;
        private readonly string _baseDir;

        public MainForm()
        {
            ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls;
            _baseDir = AppDomain.CurrentDomain.BaseDirectory;

            Text = "内经 · 遮黑默背本";
            Width = 1220;
            Height = 780;
            MinimumSize = new Size(900, 620);
            StartPosition = FormStartPosition.CenterScreen;
            BackColor = Color.FromArgb(246, 244, 239);

            _webView = new WebView2
            {
                Dock = DockStyle.Fill
            };
            Controls.Add(_webView);

            Load += MainForm_Load;
        }

        private async void MainForm_Load(object sender, EventArgs e)
        {
            string wwwDir = Path.Combine(_baseDir, "www");
            if (!Directory.Exists(wwwDir))
            {
                MessageBox.Show(
                    "未找到静态前端目录：\n" + wwwDir,
                    "内经 · 遮黑默背本",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error);
                Close();
                return;
            }

            try
            {
                string userDataDir = Path.Combine(_baseDir, "userdata", "webview2");
                Directory.CreateDirectory(userDataDir);

                var env = await CoreWebView2Environment.CreateAsync(null, userDataDir);
                await _webView.EnsureCoreWebView2Async(env);

                _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                _webView.CoreWebView2.WebMessageReceived += CoreWebView2_WebMessageReceived;

                _webView.CoreWebView2.SetVirtualHostNameToFolderMapping(
                    "neijing.app",
                    wwwDir,
                    CoreWebView2HostResourceAccessKind.Allow);

                _webView.CoreWebView2.Navigate("https://neijing.app/index.html");
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "WebView2 初始化失败（本机可能未安装 Edge WebView2 Runtime）：\n\n" +
                    ex.Message +
                    "\n\n你可以直接双击同目录下的「备用启动_浏览器.bat」在浏览器中使用。",
                    "内经 · 遮黑默背本",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning);
            }
        }

        private void CoreWebView2_WebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            string raw;
            try
            {
                raw = e.TryGetWebMessageAsString();
            }
            catch
            {
                return;
            }

            if (string.IsNullOrEmpty(raw)) return;

            Task.Run(() =>
            {
                var serializer = new JavaScriptSerializer { MaxJsonLength = int.MaxValue };
                string reqId = "";
                try
                {
                    var req = serializer.Deserialize<Dictionary<string, object>>(raw);
                    if (req == null || !req.ContainsKey("type") || Convert.ToString(req["type"]) != "webdav")
                        return;

                    reqId = req.ContainsKey("reqId") ? Convert.ToString(req["reqId"]) : "";
                    string method = req.ContainsKey("method") ? Convert.ToString(req["method"]) : "GET";
                    string url = req.ContainsKey("url") ? Convert.ToString(req["url"]) : "";
                    string user = req.ContainsKey("user") ? Convert.ToString(req["user"]) : "";
                    string pass = req.ContainsKey("pass") ? Convert.ToString(req["pass"]) : "";
                    string body = req.ContainsKey("body") && req["body"] != null ? Convert.ToString(req["body"]) : null;

                    var http = (HttpWebRequest)WebRequest.Create(url);
                    http.Method = method;
                    http.Timeout = 15000;
                    http.ReadWriteTimeout = 15000;
                    string token = Convert.ToBase64String(Encoding.UTF8.GetBytes(user + ":" + pass));
                    http.Headers["Authorization"] = "Basic " + token;

                    if (body != null && (method == "PUT" || method == "POST"))
                    {
                        byte[] bytes = Encoding.UTF8.GetBytes(body);
                        http.ContentType = "application/json; charset=utf-8";
                        http.ContentLength = bytes.Length;
                        using (var stream = http.GetRequestStream())
                        {
                            stream.Write(bytes, 0, bytes.Length);
                        }
                    }

                    int status = 0;
                    string respText = "";
                    try
                    {
                        using (var resp = (HttpWebResponse)http.GetResponse())
                        {
                            status = (int)resp.StatusCode;
                            using (var sr = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
                            {
                                respText = sr.ReadToEnd();
                            }
                        }
                    }
                    catch (WebException wex)
                    {
                        if (wex.Response is HttpWebResponse errResp)
                        {
                            status = (int)errResp.StatusCode;
                            using (var sr = new StreamReader(errResp.GetResponseStream(), Encoding.UTF8))
                            {
                                respText = sr.ReadToEnd();
                            }
                        }
                        else
                        {
                            throw;
                        }
                    }

                    SendWebDavResp(serializer, reqId, status, respText, "");
                }
                catch (Exception ex)
                {
                    SendWebDavResp(serializer, reqId, 0, "", ex.Message);
                }
            });
        }

        private void SendWebDavResp(JavaScriptSerializer serializer, string reqId, int status, string text, string error)
        {
            var payload = new Dictionary<string, object>
            {
                { "type", "webdav_resp" },
                { "reqId", reqId },
                { "status", status },
                { "text", text ?? "" },
                { "error", error ?? "" }
            };
            string json = serializer.Serialize(payload);
            try
            {
                BeginInvoke((Action)(() =>
                {
                    if (!IsDisposed && _webView != null && _webView.CoreWebView2 != null)
                    {
                        _webView.CoreWebView2.PostWebMessageAsString(json);
                    }
                }));
            }
            catch { }
        }
    }

    public static class Program
    {
        [STAThread]
        public static void Main()
        {
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new MainForm());
        }
    }
}
