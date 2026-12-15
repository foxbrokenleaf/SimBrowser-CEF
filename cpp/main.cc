#include <windows.h>

#include <memory>
#include <sstream>
#include <string>

#include "include/base/cef_callback.h"
#include "include/cef_app.h"
#include "include/cef_command_line.h"
#include "include/cef_render_process_handler.h"
#include "include/cef_version.h"
#include "include/wrapper/cef_closure_task.h"
#include "include/wrapper/cef_message_router.h"
#include "browser_manager.h"
#include "util.h"

namespace {

using namespace simbrowser;

void SetCefString(cef_string_t* field, const std::string& value) {
  CefString(field).FromString(value);
}

void EnablePerMonitorDpiAwareness() {
  using SetProcessDpiAwarenessContextFn = BOOL(WINAPI*)(void*);
  HMODULE user32 = GetModuleHandleW(L"user32.dll");
  auto set_context = reinterpret_cast<SetProcessDpiAwarenessContextFn>(
      user32 ? GetProcAddress(user32, "SetProcessDpiAwarenessContext") : nullptr);
  if (set_context) {
    // DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2 == (HANDLE)-4.
    set_context(reinterpret_cast<void*>(-4));
  } else {
    SetProcessDPIAware();
  }
}

std::string ChromeUserAgent() {
  std::ostringstream out;
  out << "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
         "AppleWebKit/537.36 (KHTML, like Gecko) Chrome/"
      << CHROME_VERSION_MAJOR << "." << CHROME_VERSION_MINOR << "."
      << CHROME_VERSION_BUILD << "." << CHROME_VERSION_PATCH
      << " Safari/537.36";
  return out.str();
}

void ReportStartupError(const std::string& message) {
  AppendTextFile(JoinPath(ExeDirectoryUtf8(), "startup-error.log"),
                 IsoUtcNow() + " " + message + "\r\n");
  if (GetEnvUtf8("SIM_BROWSER_NO_DIALOG") != "1") {
    const std::wstring text = Utf8ToWide(message);
    MessageBoxW(nullptr, text.c_str(), L"SimBrowser 无法启动",
                MB_ICONERROR | MB_OK);
  }
}

class SimBrowserApp : public CefApp,
                      public CefBrowserProcessHandler,
                      public CefRenderProcessHandler {
 public:
  CefRefPtr<CefBrowserProcessHandler> GetBrowserProcessHandler() override {
    return this;
  }
  CefRefPtr<CefRenderProcessHandler> GetRenderProcessHandler() override {
    return this;
  }

  void OnBeforeCommandLineProcessing(
      const CefString& process_type,
      CefRefPtr<CefCommandLine> command_line) override {
    (void)process_type;
    command_line->AppendSwitch("disable-gpu");
    command_line->AppendSwitch("disable-gpu-compositing");
    command_line->AppendSwitch("disable-background-timer-throttling");
    command_line->AppendSwitch("disable-renderer-backgrounding");
    command_line->AppendSwitch("disable-backgrounding-occluded-windows");
  }

  void OnContextInitialized() override {
    if (manager_) return;
    manager_ = std::make_unique<simbrowser::BrowserManager>(
        GetModuleHandleW(nullptr));
    if (!manager_->Initialize()) {
      manager_.reset();
      startup_error_ =
          "浏览器初始化失败。请确认 web\\shell 资源与 logs 目录可写。";
      CefPostTask(TID_UI, base::BindOnce([]() { CefQuitMessageLoop(); }));
    }
  }

  void OnContextCreated(CefRefPtr<CefBrowser> browser,
                        CefRefPtr<CefFrame> frame,
                        CefRefPtr<CefV8Context> context) override {
    if (!renderer_router_) {
      CefMessageRouterConfig config;
      renderer_router_ = CefMessageRouterRendererSide::Create(config);
    }
    if (renderer_router_) {
      renderer_router_->OnContextCreated(browser, frame, context);
    }
  }

  void OnContextReleased(CefRefPtr<CefBrowser> browser,
                         CefRefPtr<CefFrame> frame,
                         CefRefPtr<CefV8Context> context) override {
    if (renderer_router_) {
      renderer_router_->OnContextReleased(browser, frame, context);
    }
  }

  bool OnProcessMessageReceived(CefRefPtr<CefBrowser> browser,
                                CefRefPtr<CefFrame> frame,
                                CefProcessId source_process,
                                CefRefPtr<CefProcessMessage> message) override {
    return renderer_router_ &&
           renderer_router_->OnProcessMessageReceived(browser, frame,
                                                      source_process, message);
  }

  void ShutdownBrowserManager() { manager_.reset(); }
  const std::string& startup_error() const { return startup_error_; }

 private:
  std::unique_ptr<simbrowser::BrowserManager> manager_;
  CefRefPtr<CefMessageRouterRendererSide> renderer_router_;
  std::string startup_error_;
  IMPLEMENT_REFCOUNTING(SimBrowserApp);
};

}  // namespace

int APIENTRY wWinMain(HINSTANCE instance, HINSTANCE, LPWSTR, int) {
  CefMainArgs main_args(instance);
  CefRefPtr<SimBrowserApp> app(new SimBrowserApp);

  const int exit_code = CefExecuteProcess(main_args, app, nullptr);
  if (exit_code >= 0) {
    return exit_code;
  }

  EnablePerMonitorDpiAwareness();

  const std::string exe_dir = simbrowser::ExeDirectoryUtf8();
  std::string user_data =
      simbrowser::GetEnvUtf8("SIM_BROWSER_USER_DATA");
  if (user_data.empty()) user_data = simbrowser::LocalAppDataDirectory();
  const std::string cache_path =
      simbrowser::JoinPath(user_data, "Default");
  if (!simbrowser::EnsureDirectory(user_data) ||
      !simbrowser::EnsureDirectory(cache_path)) {
    ReportStartupError("无法创建 CEF 用户数据目录：" + user_data);
    return 1;
  }

  CefSettings settings;
  settings.no_sandbox = true;
  settings.multi_threaded_message_loop = false;
  settings.windowless_rendering_enabled = false;
  settings.command_line_args_disabled = false;
  settings.persist_session_cookies = true;
  settings.log_severity = LOGSEVERITY_WARNING;
  settings.remote_debugging_port = 0;
  settings.uncaught_exception_stack_size = 50;
  settings.background_color = CefColorSetARGB(255, 255, 255, 255);

  SetCefString(&settings.browser_subprocess_path,
               simbrowser::JoinPath(exe_dir, "SimBrowser.exe"));
  SetCefString(&settings.resources_dir_path,
               simbrowser::ExeDirectoryUtf8());
  SetCefString(&settings.locales_dir_path,
               simbrowser::JoinPath(exe_dir, "locales"));
  SetCefString(&settings.log_file,
               simbrowser::JoinPath(user_data, "cef.log"));
  SetCefString(&settings.root_cache_path, user_data);
  SetCefString(&settings.cache_path, cache_path);
  SetCefString(&settings.locale, "zh-CN");
  SetCefString(&settings.accept_language_list, "zh-CN,zh,en-US,en");
  if (simbrowser::GetEnvUtf8("SIM_BROWSER_NATIVE_UA") != "1") {
    SetCefString(&settings.user_agent, ChromeUserAgent());
  }

  if (!CefInitialize(main_args, settings, app.get(), nullptr)) {
    ReportStartupError("CEF 初始化失败，退出码 " +
                       std::to_string(CefGetExitCode()));
    return 1;
  }

  CefRunMessageLoop();
  app->ShutdownBrowserManager();
  CefShutdown();

  if (!app->startup_error().empty()) {
    ReportStartupError(app->startup_error());
    return 1;
  }
  return 0;
}
