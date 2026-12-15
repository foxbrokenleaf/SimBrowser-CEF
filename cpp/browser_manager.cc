#include "browser_manager.h"

#include <windows.h>
#include <shellapi.h>

#include <algorithm>
#include <cmath>
#include <cstdio>
#include <string>
#include <utility>
#include <vector>

#include "include/cef_app.h"
#include "include/cef_parser.h"
#include "include/cef_process_message.h"
#include "clients.h"
#include "url_utils.h"
#include "util.h"

namespace simbrowser {

namespace {

constexpr wchar_t kMainWindowClass[] = L"SimBrowserMainWindow";
constexpr wchar_t kPaneWindowClass[] = L"SimBrowserPane";
constexpr UINT_PTR kTimerNetworkMarkdown = 1;
constexpr UINT_PTR kTimerInitialLoad = 2;
constexpr UINT_PTR kTimerScreenshots = 3;
constexpr UINT kMsgClosePage = WM_APP + 1;
constexpr UINT kMsgProcessPopups = WM_APP + 2;
constexpr UINT kMsgRequestClose = WM_APP + 3;
constexpr size_t kMaxUiEvents = 400;
constexpr size_t kMaxUiNetwork = 300;

bool IsAboutBlank(const std::string& url) {
  if (url.empty()) return true;
  std::string value = url;
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char ch) {
    return static_cast<char>(std::tolower(ch));
  });
  return value == "about:blank";
}

std::string BrowserUrl(CefRefPtr<CefBrowser> browser) {
  if (!browser) return std::string();
  CefRefPtr<CefFrame> frame = browser->GetMainFrame();
  return frame ? frame->GetURL().ToString() : std::string();
}

std::string DisplayUrlTitle(const std::string& url) {
  if (url.empty() || IsAboutBlank(url)) return std::string();
  CefURLParts parts;
  if (CefParseURL(ToCefString(url), parts)) {
    const std::string host = FromCefStringStruct(parts.host);
    if (!host.empty()) return host;
  }
  return url;
}

}  // namespace

BrowserManager::BrowserManager(HINSTANCE instance) : instance_(instance) {}

BrowserManager::~BrowserManager() {
  if (router_) {
    router_->RemoveHandler(this);
    router_ = nullptr;
  }
  if (main_window_ && IsWindow(main_window_)) {
    KillTimer(main_window_, kTimerNetworkMarkdown);
    KillTimer(main_window_, kTimerInitialLoad);
    DestroyWindow(main_window_);
  }
  shell_browser_ = nullptr;
  tabs_.clear();
}

bool BrowserManager::Initialize() {
  if (!instance_ || main_window_) return false;
  if (!logger_.Init()) {
    return false;
  }
  if (!RegisterWindowClasses()) return false;

  CefMessageRouterConfig config;
  router_ = CefMessageRouterBrowserSide::Create(config);
  if (!router_) return false;
  router_->AddHandler(this, true);

  if (!CreateMainWindow()) {
    router_->RemoveHandler(this);
    router_ = nullptr;
    return false;
  }

  CreateInitialTab();
  if (!CreateShellBrowser()) {
    DestroyWindow(main_window_);
    main_window_ = nullptr;
    return false;
  }

  ShowWindow(main_window_, SW_SHOW);
  UpdateWindow(main_window_);
  SetTimer(main_window_, kTimerNetworkMarkdown, 2000, nullptr);
  return true;
}

void BrowserManager::RequestClose() {
  if (finish_started_ || closing_app_) return;
  BeginCloseApp();
}

void BrowserManager::OnNativeResize() {
  if (!main_window_ || !IsWindow(main_window_)) return;
  ResizeShellBrowser();
}

void BrowserManager::OnNativeDestroyed() {
  main_window_ = nullptr;
  if (finish_started_) return;
  if (!closing_app_) {
    closing_app_ = true;
    if (logger_.initialized() && logger_.accepting()) {
      FinalizeAllPendingNetworks("incomplete");
    }
  }
}

bool BrowserManager::IsShellBrowser(CefRefPtr<CefBrowser> browser) const {
  return shell_browser_ && browser && shell_browser_->IsSame(browser);
}

bool BrowserManager::RouteRendererMessage(CefRefPtr<CefBrowser> browser,
                                          CefRefPtr<CefFrame> frame,
                                          CefProcessId source_process,
                                          CefRefPtr<CefProcessMessage> message) {
  if (!router_) return false;
  return router_->OnProcessMessageReceived(browser, frame, source_process,
                                           message);
}

bool BrowserManager::RegisterWindowClasses() {
  WNDCLASSEXW pane = {};
  pane.cbSize = sizeof(pane);
  pane.lpfnWndProc = DefWindowProcW;
  pane.hInstance = instance_;
  pane.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  pane.hbrBackground = reinterpret_cast<HBRUSH>(GetStockObject(WHITE_BRUSH));
  pane.lpszClassName = kPaneWindowClass;
  if (!RegisterClassExW(&pane) &&
      GetLastError() != ERROR_CLASS_ALREADY_EXISTS) {
    return false;
  }

  WNDCLASSEXW main_class = {};
  main_class.cbSize = sizeof(main_class);
  main_class.style = CS_HREDRAW | CS_VREDRAW;
  main_class.lpfnWndProc = MainWndProc;
  main_class.hInstance = instance_;
  main_class.hCursor = LoadCursorW(nullptr, IDC_ARROW);
  main_class.hbrBackground = reinterpret_cast<HBRUSH>(COLOR_WINDOW + 1);
  main_class.lpszClassName = kMainWindowClass;
  if (!RegisterClassExW(&main_class) &&
      GetLastError() != ERROR_CLASS_ALREADY_EXISTS) {
    return false;
  }
  return true;
}

bool BrowserManager::CreateMainWindow() {
  UINT dpi = GetDpiForSystem();
  if (dpi == 0) dpi = 96;
  const double scale = static_cast<double>(dpi) / 96.0;

  RECT work = {};
  SystemParametersInfoW(SPI_GETWORKAREA, 0, &work, 0);
  const int work_width = work.right - work.left;
  const int work_height = work.bottom - work.top;
  int width = static_cast<int>(std::lround(1440.0 * scale));
  int height = static_cast<int>(std::lround(900.0 * scale));
  const int max_width = static_cast<int>(work_width * 0.94);
  const int max_height = static_cast<int>(work_height * 0.94);
  const int min_width = std::min(max_width, static_cast<int>(std::lround(900.0 * scale)));
  const int min_height = std::min(max_height, static_cast<int>(std::lround(620.0 * scale)));
  width = std::min(std::max(width, min_width), max_width);
  height = std::min(std::max(height, min_height), max_height);
  const int x = work.left + (work_width - width) / 2;
  const int y = work.top + (work_height - height) / 2;

  main_window_ = CreateWindowExW(
      0, kMainWindowClass, L"SimBrowser",
      WS_OVERLAPPEDWINDOW | WS_CLIPCHILDREN, x, y, width, height, nullptr,
      nullptr, instance_, this);
  return main_window_ != nullptr;
}

LRESULT CALLBACK BrowserManager::MainWndProc(HWND hwnd, UINT message,
                                             WPARAM wparam, LPARAM lparam) {
  BrowserManager* manager = nullptr;
  if (message == WM_NCCREATE) {
    auto* create = reinterpret_cast<CREATESTRUCTW*>(lparam);
    manager = static_cast<BrowserManager*>(create->lpCreateParams);
    SetWindowLongPtrW(hwnd, GWLP_USERDATA,
                      reinterpret_cast<LONG_PTR>(manager));
    return DefWindowProcW(hwnd, message, wparam, lparam);
  }
  manager = reinterpret_cast<BrowserManager*>(
      GetWindowLongPtrW(hwnd, GWLP_USERDATA));
  if (!manager) {
    return DefWindowProcW(hwnd, message, wparam, lparam);
  }
  return manager->HandleMainMessage(hwnd, message, wparam, lparam);
}

LRESULT BrowserManager::HandleMainMessage(HWND hwnd, UINT message,
                                          WPARAM wparam, LPARAM lparam) {
  switch (message) {
    case WM_CLOSE:
      if (!finish_started_) BeginCloseApp();
      return 0;
    case WM_SIZE:
      OnNativeResize();
      return 0;
    case WM_TIMER:
      if (wparam == kTimerNetworkMarkdown) {
        logger_.RefreshNetworkMarkdownIfDirty();
      } else if (wparam == kTimerInitialLoad) {
        HandleInitialLoadTimer();
      } else if (wparam == kTimerScreenshots) {
        HandleScreenshotTimer();
      }
      return 0;
    case WM_APP + 1:
      OnClosePageMessage(static_cast<int>(wparam));
      return 0;
    case WM_APP + 2:
      OnPopupQueueMessage();
      return 0;
    case WM_APP + 3:
      if (!finish_started_) BeginCloseApp();
      return 0;
    case WM_DESTROY:
      OnNativeDestroyed();
      return 0;
    default:
      return DefWindowProcW(hwnd, message, wparam, lparam);
  }
}

HWND BrowserManager::CreatePaneWindow(bool visible) {
  if (!main_window_) return nullptr;
  return CreateWindowExW(
      0, kPaneWindowClass, L"",
      WS_CHILD | WS_CLIPCHILDREN | WS_CLIPSIBLINGS | (visible ? WS_VISIBLE : 0),
      0, 0, 0, 0, main_window_, nullptr, instance_, nullptr);
}

void BrowserManager::ResizeBrowserToParent(CefRefPtr<CefBrowser> browser,
                                           HWND parent) {
  if (!browser || !parent || !IsWindow(parent)) return;
  CefRefPtr<CefBrowserHost> host = browser->GetHost();
  if (!host) return;
  HWND child = host->GetWindowHandle();
  if (!child || !IsWindow(child)) return;
  RECT rect = {};
  GetClientRect(parent, &rect);
  const int width = std::max(0, static_cast<int>(rect.right - rect.left));
  const int height = std::max(0, static_cast<int>(rect.bottom - rect.top));
  SetWindowPos(child, nullptr, 0, 0, width, height,
               SWP_NOZORDER | SWP_NOACTIVATE);
}

void BrowserManager::ResizeShellBrowser() {
  if (!main_window_ || !IsWindow(main_window_)) return;
  RECT client = {};
  GetClientRect(main_window_, &client);
  const int width = std::max(0, static_cast<int>(client.right - client.left));
  const int height = std::max(0, static_cast<int>(client.bottom - client.top));
  if (shell_wrapper_ && IsWindow(shell_wrapper_)) {
    SetWindowPos(shell_wrapper_, nullptr, 0, 0, width, height,
                 SWP_NOZORDER | SWP_NOACTIVATE);
  }
  if (shell_browser_) {
    ResizeBrowserToParent(shell_browser_, shell_wrapper_);
  }
}

void BrowserManager::ResizePageBrowser(Tab* tab) {
  if (!tab || !tab->browser || !tab->wrapper) return;
  ResizeBrowserToParent(tab->browser, tab->wrapper);
}

BrowserManager::Tab* BrowserManager::AddTab(const std::string& url,
                                            bool activate,
                                            bool focus_address,
                                            bool focus_page) {
  if (closing_app_) return nullptr;
  Tab tab;
  tab.id = NextTabId();
  tab.url = url.empty() ? "about:blank" : url;
  tab.pending_url = IsAboutBlank(tab.url) ? std::string() : tab.url;
  tab.focus_address_on_ready = focus_address;
  tab.focus_page_on_ready = focus_page;
  tabs_.push_back(std::move(tab));
  if (activate) {
    active_tab_id_ = tabs_.back().id;
    if (layout_known_) {
      Tab* created = &tabs_.back();
      EnsureTabBrowser(created);
      UpdateActiveWindow(false);
    } else {
      UpdateWindowTitle();
    }
  }
  return &tabs_.back();
}

void BrowserManager::CreateInitialTab() {
  AddTab("about:blank", true, true, false);
}

std::string BrowserManager::NextTabId() {
  ++tab_sequence_;
  char buffer[32] = {};
  std::snprintf(buffer, sizeof(buffer), "tab-%02d", tab_sequence_);
  return buffer;
}

bool BrowserManager::CreateShellBrowser() {
  if (!main_window_) return false;
  RECT client_rect = {};
  GetClientRect(main_window_, &client_rect);
  const int width =
      std::max(1, static_cast<int>(client_rect.right - client_rect.left));
  const int height =
      std::max(1, static_cast<int>(client_rect.bottom - client_rect.top));

  shell_wrapper_ = CreatePaneWindow(true);
  if (!shell_wrapper_) return false;
  SetWindowPos(shell_wrapper_, nullptr, 0, 0, width, height,
               SWP_NOZORDER | SWP_NOACTIVATE);

  const std::string shell_html =
      JoinPath(JoinPath(JoinPath(ExeDirectoryUtf8(), "web"), "shell"),
               "index.html");
  if (!FileExists(shell_html)) {
    DestroyWindow(shell_wrapper_);
    shell_wrapper_ = nullptr;
    return false;
  }

  CefWindowInfo window_info;
  window_info.SetAsChild(shell_wrapper_, CefRect(0, 0, width, height));
  window_info.runtime_style = CEF_RUNTIME_STYLE_ALLOY;

  CefBrowserSettings browser_settings;
  browser_settings.background_color = CefColorSetARGB(255, 255, 255, 255);
  CefRefPtr<ShellClient> client(new ShellClient(this));
  const std::string shell_url = FileUrlFromPath(shell_html);
  if (!CefBrowserHost::CreateBrowser(window_info, client,
                                     ToCefString(shell_url), browser_settings,
                                     nullptr, nullptr)) {
    DestroyWindow(shell_wrapper_);
    shell_wrapper_ = nullptr;
    return false;
  }
  return true;
}

void BrowserManager::OnShellCreated(CefRefPtr<CefBrowser> browser) {
  shell_browser_ = browser;
  ++browser_count_;
  ResizeShellBrowser();
  UpdateWindowTitle();
  if (shell_browser_ && shell_browser_->GetHost()) {
    shell_browser_->GetHost()->SetFocus(true);
  }
}

void BrowserManager::OnShellBeforeClose(CefRefPtr<CefBrowser> browser) {
  (void)browser;
  shell_browser_ = nullptr;
  OnBrowserDestroyed();
  if (!closing_app_ && main_window_ && IsWindow(main_window_)) {
    PostMessageW(main_window_, kMsgRequestClose, 0, 0);
  }
}

void BrowserManager::OnBrowserDestroyed() {
  if (browser_count_ > 0) --browser_count_;
  MaybeFinishClose();
}

void BrowserManager::OnShellLayout(double x, double y, double width,
                                   double height, double dpr) {
  if (closing_app_) return;
  double scale = (dpr > 0.1 && dpr < 10.0) ? dpr : 1.0;
  const int px = std::max(0, static_cast<int>(std::lround(x * scale)));
  const int py = std::max(0, static_cast<int>(std::lround(y * scale)));
  const int pw = std::max(0, static_cast<int>(std::lround(width * scale)));
  const int ph = std::max(0, static_cast<int>(std::lround(height * scale)));
  page_rect_ = CefRect(px, py, pw, ph);
  layout_known_ = pw > 0 && ph > 0;
  if (!layout_known_) {
    ApplyLayoutToTabs(false);
    return;
  }
  Tab* active = ActiveTab();
  if (active && !active->browser) {
    EnsureTabBrowser(active);
  }
  ApplyLayoutToTabs(true);
}

void BrowserManager::ApplyLayoutToTabs(bool show_active) {
  for (Tab& tab : tabs_) {
    if (!tab.wrapper || !IsWindow(tab.wrapper)) continue;
    const bool is_active = tab.id == active_tab_id_;
    if (show_active && layout_known_ && is_active && page_rect_.width > 0 &&
        page_rect_.height > 0) {
      SetWindowPos(tab.wrapper, HWND_TOP, page_rect_.x, page_rect_.y,
                   page_rect_.width, page_rect_.height,
                   SWP_NOACTIVATE | SWP_SHOWWINDOW);
      ResizePageBrowser(&tab);
    } else {
      ShowWindow(tab.wrapper, SW_HIDE);
    }
  }
}

void BrowserManager::UpdateActiveWindow(bool focus_page) {
  if (!main_window_) return;
  Tab* active = ActiveTab();
  if (!active) {
    ApplyLayoutToTabs(false);
    return;
  }
  if (layout_known_ && !active->browser) {
    if (focus_page) active->focus_page_on_ready = true;
    EnsureTabBrowser(active);
  }
  ApplyLayoutToTabs(true);
  if (focus_page) {
    if (active->browser) {
      FocusActivePage();
    } else {
      active->focus_page_on_ready = true;
    }
  }
  UpdateWindowTitle();
}

BrowserManager::Tab* BrowserManager::FindTab(const std::string& tab_id) {
  for (Tab& tab : tabs_) {
    if (tab.id == tab_id) return &tab;
  }
  return nullptr;
}

BrowserManager::Tab* BrowserManager::FindTabByBrowser(
    CefRefPtr<CefBrowser> browser) {
  if (!browser) return nullptr;
  for (Tab& tab : tabs_) {
    if (tab.browser && tab.browser->IsSame(browser)) return &tab;
  }
  return nullptr;
}

std::string BrowserManager::FindTabIdByBrowser(
    CefRefPtr<CefBrowser> browser) const {
  if (!browser) return std::string();
  for (const Tab& tab : tabs_) {
    if (tab.browser && tab.browser->IsSame(browser)) return tab.id;
  }
  return std::string();
}

BrowserManager::Tab* BrowserManager::ActiveTab() {
  if (active_tab_id_.empty()) return nullptr;
  return FindTab(active_tab_id_);
}

int BrowserManager::ActiveTabIndex() const {
  for (size_t i = 0; i < tabs_.size(); ++i) {
    if (tabs_[i].id == active_tab_id_) return static_cast<int>(i);
  }
  return -1;
}

bool BrowserManager::BrowserExistsForTab(const Tab& tab) const {
  return static_cast<bool>(tab.browser);
}

bool BrowserManager::EnsureTabBrowser(Tab* tab) {
  if (!tab || closing_app_) return false;
  if (tab->browser) return true;
  if (!layout_known_ || page_rect_.width <= 0 || page_rect_.height <= 0) {
    return false;
  }

  if (!tab->wrapper || !IsWindow(tab->wrapper)) {
    tab->wrapper = CreatePaneWindow(false);
    if (!tab->wrapper) return false;
    SetWindowPos(tab->wrapper, nullptr, page_rect_.x, page_rect_.y,
                 page_rect_.width, page_rect_.height,
                 SWP_NOZORDER | SWP_NOACTIVATE);
  }

  tab->pending_url = IsAboutBlank(tab->url) ? std::string() : tab->url;
  tab->initial_load_done = false;
  tab->browser_created_ms = NowUnixMs();

  CefWindowInfo window_info;
  window_info.SetAsChild(tab->wrapper,
                         CefRect(0, 0, page_rect_.width, page_rect_.height));
  window_info.runtime_style = CEF_RUNTIME_STYLE_ALLOY;

  CefBrowserSettings browser_settings;
  browser_settings.background_color = CefColorSetARGB(255, 255, 255, 255);
  CefRefPtr<PageClient> client(new PageClient(this, tab->id));
  CefRefPtr<CefBrowser> browser = CefBrowserHost::CreateBrowserSync(
      window_info, client, CefString("about:blank"), browser_settings, nullptr,
      nullptr);
  if (!browser) {
    DestroyWindow(tab->wrapper);
    tab->wrapper = nullptr;
    tab->browser_created_ms = 0;
    return false;
  }

  Tab* current = FindTab(tab->id);
  if (!current) return false;
  if (!current->browser) current->browser = browser;
  if (current->id == active_tab_id_) {
    ShowWindow(current->wrapper, SW_SHOWNA);
    SetWindowPos(current->wrapper, HWND_TOP, page_rect_.x, page_rect_.y,
                 page_rect_.width, page_rect_.height,
                 SWP_NOACTIVATE | SWP_SHOWWINDOW);
  }
  ResizePageBrowser(current);
  if (!current->initial_load_done) {
    SetTimer(main_window_, kTimerInitialLoad, 700, nullptr);
  }
  return true;
}

void BrowserManager::OnPageCreated(const std::string& tab_id,
                                   CefRefPtr<CefBrowser> browser) {
  ++browser_count_;
  Tab* tab = FindTab(tab_id);
  if (!tab) return;
  if (!tab->browser) tab->browser = browser;
  if (tab->browser_created_ms == 0) tab->browser_created_ms = NowUnixMs();
  ResizePageBrowser(tab);
  if (tab->id == active_tab_id_ && tab->wrapper &&
      IsWindow(tab->wrapper)) {
    ShowWindow(tab->wrapper, SW_SHOWNA);
  }
  if (!tab->initial_load_done) {
    SetTimer(main_window_, kTimerInitialLoad, 700, nullptr);
  }
}

void BrowserManager::OnPageBeforeClose(const std::string& tab_id,
                                       CefRefPtr<CefBrowser> browser) {
  (void)browser;
  Tab* tab = FindTab(tab_id);
  if (tab) {
    tab->browser = nullptr;
  }
  if (!closing_app_) {
    FinalizePendingForTab(tab_id, "incomplete");
  }
  OnBrowserDestroyed();
}

void BrowserManager::OnPageTitle(const std::string& tab_id,
                                 const CefString& title) {
  Tab* tab = FindTab(tab_id);
  if (!tab) return;
  tab->title = title.ToString();
  if (tab->id == active_tab_id_) UpdateWindowTitle();
}

void BrowserManager::OnPageAddress(const std::string& tab_id,
                                   const CefString& url) {
  Tab* tab = FindTab(tab_id);
  if (!tab) return;
  const std::string value = url.ToString();
  if (!value.empty()) tab->url = value;
  if (tab->id == active_tab_id_) UpdateWindowTitle();
}

void BrowserManager::OnPageLoading(const std::string& tab_id, bool is_loading,
                                   bool can_go_back, bool can_go_forward) {
  Tab* tab = FindTab(tab_id);
  if (!tab) return;
  const bool was_loading = tab->loading;
  tab->loading = is_loading;
  tab->can_go_back = can_go_back;
  tab->can_go_forward = can_go_forward;
  if (is_loading && !was_loading && tab->initial_load_done) {
    std::string nav_url = tab->url;
    if (tab->browser) {
      const std::string current = BrowserUrl(tab->browser);
      if (!current.empty() && !IsAboutBlank(current)) nav_url = current;
    }
    if (!nav_url.empty() && !IsAboutBlank(nav_url)) {
      CefRefPtr<CefDictionaryValue> data = MakeDictionary();
      data->SetString("url", ToCefString(nav_url));
      data->SetBool("inPage", false);
      logger_.RecordEvent("navigation", tab->id, nav_url, tab->title, data);
    }
  }
}

void BrowserManager::FinishInitialTabLoad(Tab* tab, bool force) {
  if (!tab || tab->initial_load_done) return;
  const std::string current =
      tab->browser ? BrowserUrl(tab->browser) : std::string();
  if (!force && !current.empty() && !IsAboutBlank(current)) {
    tab->initial_load_done = true;
    tab->pending_url.clear();
  } else {
    tab->initial_load_done = true;
    std::string next = tab->pending_url;
    tab->pending_url.clear();
    if (tab->browser && !next.empty() && !IsAboutBlank(next) &&
        current != next) {
      tab->browser->GetMainFrame()->LoadURL(ToCefString(next));
    }
  }
  if (tab->id == active_tab_id_) {
    if (tab->focus_page_on_ready) {
      FocusActivePage();
    } else if (tab->focus_address_on_ready) {
      FocusAddressBar();
    }
  }
  tab->focus_page_on_ready = false;
  tab->focus_address_on_ready = false;
}

void BrowserManager::QueueScreenshot(const std::string& tab_id,
                                     const std::string& kind,
                                     const std::string& source_event_id,
                                     int64_t delay_ms) {
  if (closing_app_ || !main_window_ || source_event_id.empty()) return;
  if (!FindTab(tab_id)) return;
  QueuedScreenshot request;
  request.tab_id = tab_id;
  request.kind = kind == "click" ? "click" : "page";
  request.source_event_id = source_event_id;
  request.due_ms = NowUnixMs() + std::max<int64_t>(0, delay_ms);
  queued_screenshots_.push_back(std::move(request));
  UpdateScreenshotTimer();
}

void BrowserManager::UpdateScreenshotTimer() {
  if (!main_window_ || !IsWindow(main_window_)) return;
  if (closing_app_ || queued_screenshots_.empty()) {
    KillTimer(main_window_, kTimerScreenshots);
    return;
  }
  int64_t earliest = queued_screenshots_.front().due_ms;
  for (const QueuedScreenshot& request : queued_screenshots_) {
    earliest = std::min(earliest, request.due_ms);
  }
  int64_t delay = earliest - NowUnixMs();
  if (delay < 10) delay = 10;
  if (delay > 60000) delay = 60000;
  SetTimer(main_window_, kTimerScreenshots, static_cast<UINT>(delay), nullptr);
}

void BrowserManager::HandleScreenshotTimer() {
  if (closing_app_) {
    queued_screenshots_.clear();
    UpdateScreenshotTimer();
    return;
  }
  const int64_t now = NowUnixMs();
  std::vector<QueuedScreenshot> pending;
  pending.reserve(queued_screenshots_.size());
  for (const QueuedScreenshot& request : queued_screenshots_) {
    if (request.due_ms <= now) {
      RequestScreenshot(request);
    } else {
      pending.push_back(request);
    }
  }
  queued_screenshots_ = std::move(pending);
  UpdateScreenshotTimer();
}

void BrowserManager::RequestScreenshot(const QueuedScreenshot& request) {
  if (closing_app_) return;
  Tab* tab = FindTab(request.tab_id);
  if (!tab || !tab->browser) return;
  if (request.kind == "page" && tab->id != active_tab_id_) return;
  CefRefPtr<CefDictionaryValue> params = MakeDictionary();
  params->SetString("format", ToCefString("png"));
  params->SetBool("captureBeyondViewport", false);
  const int id = tab->browser->GetHost()->ExecuteDevToolsMethod(
      NextCdpId(), ToCefString("Page.captureScreenshot"), params);
  if (id == 0) return;
  CdpAction action;
  action.type = CdpAction::Type::Screenshot;
  action.tab_id = tab->id;
  action.screenshot_kind = request.kind;
  action.screenshot_source_event_id = request.source_event_id;
  action.screenshot_page_url = tab->url;
  action.screenshot_page_title = tab->title;
  cdp_actions_[id] = std::move(action);
}

void BrowserManager::HandleInitialLoadTimer() {
  const int64_t now = NowUnixMs();
  bool waiting = false;
  for (Tab& tab : tabs_) {
    if (!tab.browser || tab.initial_load_done) continue;
    if (tab.browser_created_ms > 0 && now - tab.browser_created_ms >= 700) {
      FinishInitialTabLoad(&tab, true);
    } else {
      waiting = true;
    }
  }
  if (!waiting) {
    KillTimer(main_window_, kTimerInitialLoad);
  }
}

void BrowserManager::OnPageLoadEnd(const std::string& tab_id,
                                   const CefString& url_value) {
  Tab* tab = FindTab(tab_id);
  if (!tab) return;
  const std::string url = url_value.ToString();
  if (!tab->initial_load_done) {
    FinishInitialTabLoad(tab, false);
  }
  if (!url.empty() && !IsAboutBlank(url)) {
    CefRefPtr<CefDictionaryValue> data = MakeDictionary();
    data->SetString("url", ToCefString(url));
    data->SetString("title", ToCefString(tab->title));
    data->SetBool("inPage", false);
    const std::string event_id =
        logger_.RecordEvent("page-load", tab->id, url, tab->title, data);
    if (!event_id.empty()) {
      QueueScreenshot(tab->id, "page", event_id, 900);
    }
  }
}

void BrowserManager::OnPageLoadError(const std::string& tab_id, int error_code,
                                     const CefString& error_text,
                                     const CefString& failed_url) {
  Tab* tab = FindTab(tab_id);
  if (!tab || error_code == -3) return;
  CefRefPtr<CefDictionaryValue> data = MakeDictionary();
  data->SetString("url", failed_url);
  data->SetInt("errorCode", error_code);
  data->SetString("errorDescription", error_text);
  data->SetBool("isMainFrame", true);
  data->SetString("stage", "cef-load-error");
  logger_.RecordEvent("page-error", tab->id, failed_url.ToString(), tab->title,
                      data);
}

bool BrowserManager::OnPageBeforePopup(const std::string& tab_id,
                                       const CefString& target_url) {
  if (closing_app_) return true;
  Tab* tab = FindTab(tab_id);
  if (!tab) return true;
  std::string target = target_url.ToString();
  if (target.empty()) target = "about:blank";
  const bool allowed = IsAllowedPopupUrl(target);
  CefRefPtr<CefDictionaryValue> data = MakeDictionary();
  data->SetString("url", ToCefString(target));
  data->SetBool("blocked", !allowed);
  logger_.RecordEvent("window-open", tab->id, tab->url, tab->title, data);
  if (!allowed) return true;

  QueuedPopup popup;
  popup.source_tab_id = tab_id;
  popup.url = target;
  queued_popups_.push_back(std::move(popup));
  if (!popup_message_pending_ && main_window_ && IsWindow(main_window_)) {
    if (PostMessageW(main_window_, kMsgProcessPopups, 0, 0)) {
      popup_message_pending_ = true;
    } else {
      queued_popups_.clear();
    }
  }
  return true;
}

void BrowserManager::OnPageConsole(const std::string& tab_id, int level,
                                   const CefString& message,
                                   const CefString& source, int line) {
  Tab* tab = FindTab(tab_id);
  if (!tab) return;
  std::string level_text = "log";
  switch (level) {
    case LOGSEVERITY_VERBOSE:
      level_text = "debug";
      break;
    case LOGSEVERITY_INFO:
      level_text = "log";
      break;
    case LOGSEVERITY_WARNING:
      level_text = "warn";
      break;
    case LOGSEVERITY_ERROR:
      level_text = "error";
      break;
    case LOGSEVERITY_FATAL:
      level_text = "fatal";
      break;
    default:
      break;
  }
  CefRefPtr<CefDictionaryValue> data = MakeDictionary();
  data->SetString("level", ToCefString(level_text));
  data->SetString("text", message);
  data->SetString("url", source);
  if (line >= 0) data->SetInt("lineNumber", line);
  logger_.RecordEvent("console", tab->id, tab->url, tab->title, data);
}

void BrowserManager::OnPopupQueueMessage() {
  popup_message_pending_ = false;
  if (closing_app_) {
    queued_popups_.clear();
    return;
  }
  std::vector<QueuedPopup> pending;
  pending.swap(queued_popups_);
  for (const QueuedPopup& popup : pending) {
    if (closing_app_) break;
    AddTab(popup.url, true, false, true);
  }
}

void BrowserManager::OnClosePageMessage(int browser_id) {
  if (closing_app_) return;
  for (Tab& tab : tabs_) {
    if (tab.browser && tab.browser->GetIdentifier() == browser_id) {
      CloseTab(tab.id);
      return;
    }
  }
}

bool BrowserManager::DoPageClose(CefRefPtr<CefBrowser> browser) {
  if (!browser) return true;
  if (!closing_app_ && main_window_ && IsWindow(main_window_)) {
    PostMessageW(main_window_, kMsgClosePage, browser->GetIdentifier(), 0);
  }
  return true;
}

void BrowserManager::FocusAddressBar() {
  if (!shell_browser_ || !shell_browser_->GetHost()) return;
  shell_browser_->GetHost()->SetFocus(true);
  CefRefPtr<CefFrame> frame = shell_browser_->GetMainFrame();
  if (frame) {
    frame->ExecuteJavaScript(
        "window.__simFocusAddress && window.__simFocusAddress();", CefString(),
        0);
  }
}

void BrowserManager::FocusActivePage() {
  Tab* tab = ActiveTab();
  if (!tab) return;
  if (tab->browser && tab->browser->GetHost()) {
    if (tab->wrapper && IsWindow(tab->wrapper)) {
      ShowWindow(tab->wrapper, SW_SHOWNA);
    }
    tab->browser->GetHost()->SetFocus(true);
  } else {
    tab->focus_page_on_ready = true;
  }
}

void BrowserManager::UpdateWindowTitle() {
  if (!main_window_ || !IsWindow(main_window_)) return;
  Tab* tab = ActiveTab();
  std::string title = "SimBrowser";
  if (tab) {
    const std::string name = tab->title.empty() ? DisplayUrlTitle(tab->url)
                                                : tab->title;
    if (!name.empty()) title = name + " - SimBrowser";
  }
  SetWindowTextW(main_window_, Utf8ToWide(title).c_str());
}

void BrowserManager::LoadUrlInTab(Tab* tab, const std::string& url) {
  if (!tab) return;
  if (!tab->browser) {
    tab->pending_url = IsAboutBlank(url) ? std::string() : url;
    EnsureTabBrowser(tab);
    return;
  }
  if (!tab->initial_load_done) {
    tab->pending_url = IsAboutBlank(url) ? std::string() : url;
    return;
  }
  if (tab->browser->GetMainFrame()) {
    tab->browser->GetMainFrame()->LoadURL(ToCefString(url));
  }
}

void BrowserManager::DestroyTabBrowser(Tab* tab) {
  if (!tab) return;
  if (tab->wrapper && IsWindow(tab->wrapper)) {
    DestroyWindow(tab->wrapper);
  }
  tab->wrapper = nullptr;
}

void BrowserManager::ActivateTab(const std::string& tab_id, bool focus_page) {
  if (closing_app_) return;
  Tab* tab = FindTab(tab_id);
  if (!tab) return;
  if (active_tab_id_ != tab_id) {
    active_tab_id_ = tab_id;
    tab->focus_address_on_ready = false;
    if (focus_page) tab->focus_page_on_ready = true;
    UpdateActiveWindow(focus_page);
  } else if (focus_page) {
    FocusActivePage();
  }
}

void BrowserManager::CloseTab(const std::string& tab_id) {
  if (closing_app_) return;
  int index = -1;
  for (size_t i = 0; i < tabs_.size(); ++i) {
    if (tabs_[i].id == tab_id) {
      index = static_cast<int>(i);
      break;
    }
  }
  if (index < 0) return;
  if (tabs_.size() == 1) {
    BeginCloseApp();
    return;
  }

  FinalizePendingForTab(tab_id, "incomplete");

  const bool was_active = tabs_[index].id == active_tab_id_;
  HWND wrapper = tabs_[index].wrapper;
  std::string new_active_id;
  if (was_active) {
    const size_t next_index =
        (static_cast<size_t>(index) + 1 < tabs_.size()) ? index + 1 : index - 1;
    new_active_id = tabs_[next_index].id;
  }
  tabs_.erase(tabs_.begin() + index);
  if (was_active) {
    active_tab_id_ = new_active_id;
    Tab* next = FindTab(active_tab_id_);
    if (next && !next->browser && layout_known_) {
      next->focus_page_on_ready = true;
      EnsureTabBrowser(next);
    }
  }
  if (wrapper && IsWindow(wrapper)) {
    DestroyWindow(wrapper);
  }
  if (was_active) {
    UpdateActiveWindow(true);
  }
  UpdateWindowTitle();
}

bool BrowserManager::HandleKeyboardShortcut(CefRefPtr<CefBrowser> browser,
                                            const CefKeyEvent& event,
                                            bool* is_keyboard_shortcut) {
  (void)browser;
  if (event.type != KEYEVENT_RAWKEYDOWN &&
      event.type != KEYEVENT_KEYDOWN) {
    return false;
  }
  const bool ctrl =
      (event.modifiers & EVENTFLAG_CONTROL_DOWN) != 0;
  const bool alt = (event.modifiers & EVENTFLAG_ALT_DOWN) != 0;
  const bool shift = (event.modifiers & EVENTFLAG_SHIFT_DOWN) != 0;
  const int key = event.windows_key_code;

  auto handled = [is_keyboard_shortcut]() {
    if (is_keyboard_shortcut) *is_keyboard_shortcut = true;
    return true;
  };

  if (ctrl && !alt) {
    if (key == 'L' && !shift) {
      FocusAddressBar();
      return handled();
    }
    if (key == 'L' && shift) {
      panel_open_ = !panel_open_;
      return handled();
    }
    if (key == 'T' && !shift) {
      AddTab("about:blank", true, true, false);
      return handled();
    }
    if (key == 'W' && !shift) {
      if (Tab* active = ActiveTab()) CloseTab(active->id);
      return handled();
    }
    if (key == 'R') {
      Tab* active = ActiveTab();
      if (active && active->browser) {
        if (shift) {
          active->browser->ReloadIgnoreCache();
        } else {
          active->browser->Reload();
        }
        FocusActivePage();
      }
      return handled();
    }
    if (key == VK_TAB) {
      if (!tabs_.empty()) {
        const int index = ActiveTabIndex();
        int next = index;
        if (next < 0) next = 0;
        else if (shift) {
          next = (next - 1 + static_cast<int>(tabs_.size())) %
                 static_cast<int>(tabs_.size());
        } else {
          next = (next + 1) % static_cast<int>(tabs_.size());
        }
        ActivateTab(tabs_[static_cast<size_t>(next)].id, true);
      }
      return handled();
    }
  } else if (!ctrl && alt && !shift) {
    Tab* active = ActiveTab();
    if (active && active->browser) {
      if (key == VK_LEFT) {
        if (active->browser->CanGoBack()) {
          active->browser->GoBack();
          FocusActivePage();
        }
        return handled();
      }
      if (key == VK_RIGHT) {
        if (active->browser->CanGoForward()) {
          active->browser->GoForward();
          FocusActivePage();
        }
        return handled();
      }
    }
  } else if (!ctrl && !alt && key == VK_F5) {
    Tab* active = ActiveTab();
    if (active && active->browser) {
      active->browser->Reload();
      FocusActivePage();
    }
    return handled();
  }
  return false;
}

void BrowserManager::BeginCloseApp() {
  if (closing_app_ || finish_started_) return;
  closing_app_ = true;
  if (main_window_ && IsWindow(main_window_)) {
    KillTimer(main_window_, kTimerNetworkMarkdown);
    KillTimer(main_window_, kTimerInitialLoad);
    KillTimer(main_window_, kTimerScreenshots);
    ShowWindow(main_window_, SW_HIDE);
  }
  queued_screenshots_.clear();
  if (logger_.initialized() && logger_.accepting()) {
    FinalizeAllPendingNetworks("incomplete");
  }
  if (logger_.initialized() && !logger_.finalized()) {
    logger_.Finalize();
  }
  cdp_actions_.clear();
  queued_popups_.clear();
  closing_teardown_ = true;
  for (Tab& tab : tabs_) {
    if (tab.wrapper && IsWindow(tab.wrapper)) {
      DestroyWindow(tab.wrapper);
      tab.wrapper = nullptr;
    }
  }
  if (shell_wrapper_ && IsWindow(shell_wrapper_)) {
    DestroyWindow(shell_wrapper_);
    shell_wrapper_ = nullptr;
  }
  closing_teardown_ = false;
  MaybeFinishClose();
}

void BrowserManager::MaybeFinishClose() {
  if (closing_app_ && !closing_teardown_ && browser_count_ == 0 &&
      !finish_started_) {
    FinishClose();
  }
}

void BrowserManager::FinishClose() {
  if (finish_started_) return;
  finish_started_ = true;
  if (router_) {
    router_->RemoveHandler(this);
    router_ = nullptr;
  }
  shell_browser_ = nullptr;
  if (main_window_ && IsWindow(main_window_)) {
    DestroyWindow(main_window_);
  }
  CefQuitMessageLoop();
}

}  // namespace simbrowser
