#pragma once

#include <windows.h>

#include <cstdint>
#include <map>
#include <string>
#include <vector>

#include "include/cef_base.h"
#include "include/cef_browser.h"
#include "include/cef_keyboard_handler.h"
#include "include/wrapper/cef_message_router.h"
#include "session_logger.h"

namespace simbrowser {

class BrowserManager : public CefMessageRouterBrowserSide::Handler {
 public:
  explicit BrowserManager(HINSTANCE instance);
  ~BrowserManager() override;

  BrowserManager(const BrowserManager&) = delete;
  BrowserManager& operator=(const BrowserManager&) = delete;

  bool Initialize();
  void RequestClose();
  void OnNativeResize();
  void OnNativeDestroyed();

  bool IsShellBrowser(CefRefPtr<CefBrowser> browser) const;
  bool RouteRendererMessage(CefRefPtr<CefBrowser> browser,
                            CefRefPtr<CefFrame> frame,
                            CefProcessId source_process,
                            CefRefPtr<CefProcessMessage> message);

  void OnShellCreated(CefRefPtr<CefBrowser> browser);
  void OnShellBeforeClose(CefRefPtr<CefBrowser> browser);
  void OnShellLayout(double x, double y, double width, double height,
                     double dpr);

  void OnPageCreated(const std::string& tab_id,
                     CefRefPtr<CefBrowser> browser);
  void OnPageBeforeClose(const std::string& tab_id,
                         CefRefPtr<CefBrowser> browser);
  void OnPageTitle(const std::string& tab_id, const CefString& title);
  void OnPageAddress(const std::string& tab_id, const CefString& url);
  void OnPageLoading(const std::string& tab_id, bool is_loading,
                     bool can_go_back, bool can_go_forward);
  void OnPageLoadEnd(const std::string& tab_id, const CefString& url);
  void OnPageLoadError(const std::string& tab_id, int error_code,
                       const CefString& error_text,
                       const CefString& failed_url);
  bool OnPageBeforePopup(const std::string& tab_id,
                         const CefString& target_url);
  void OnPageConsole(const std::string& tab_id, int level,
                     const CefString& message, const CefString& source,
                     int line);
  void OnPageDevToolsEvent(const std::string& tab_id,
                           const CefString& method, const void* params,
                           size_t params_size);
  void OnPageDevToolsMethodResult(const std::string& tab_id, int message_id,
                                  bool success, const void* result,
                                  size_t result_size);
  void EnableNetworkCapture(const std::string& tab_id);
  bool DoPageClose(CefRefPtr<CefBrowser> browser);
  bool HandleKeyboardShortcut(CefRefPtr<CefBrowser> browser,
                              const CefKeyEvent& event,
                              bool* is_keyboard_shortcut);

  SessionLogger& logger() { return logger_; }

  // CefMessageRouterBrowserSide::Handler
  bool OnQuery(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
               int64_t query_id, const CefString& request, bool persistent,
               CefRefPtr<Callback> callback) override;
  void OnQueryCanceled(CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
                       int64_t query_id) override;

 private:
  struct Tab {
    std::string id;
    std::string title;
    std::string url = "about:blank";
    bool loading = false;
    bool can_go_back = false;
    bool can_go_forward = false;
    std::string pending_url;
    std::string capture_error;
    HWND wrapper = nullptr;
    CefRefPtr<CefBrowser> browser;
    bool initial_load_done = false;
    bool focus_address_on_ready = false;
    bool focus_page_on_ready = false;
    int64_t browser_created_ms = 0;
  };

  struct PendingNetwork {
    CefRefPtr<CefDictionaryValue> record;
    std::string tab_id;
    std::string request_id;
    std::string key;
    std::string method;
    int64_t start_ms = 0;
    int64_t finish_ms = 0;
    bool finished = false;
    bool failed = false;
    bool post_data_requested = false;
    bool post_data_done = false;
    bool body_requested = false;
    bool body_skipped = false;
    bool has_status_extra = false;
    int status_extra = 0;
    bool has_response_headers_extra = false;
  };

  struct CdpAction {
    enum class Type { GetResponseBody, GetRequestPostData, Screenshot };
    Type type = Type::GetResponseBody;
    std::string network_key;
    std::string tab_id;
    std::string screenshot_kind;
    std::string screenshot_source_event_id;
    std::string screenshot_page_url;
    std::string screenshot_page_title;
  };

  struct QueuedPopup {
    std::string source_tab_id;
    std::string url;
    bool user_gesture = false;
  };

  struct QueuedScreenshot {
    std::string tab_id;
    std::string kind;
    std::string source_event_id;
    int64_t due_ms = 0;
  };

  static LRESULT CALLBACK MainWndProc(HWND hwnd, UINT message, WPARAM wparam,
                                      LPARAM lparam);
  LRESULT HandleMainMessage(HWND hwnd, UINT message, WPARAM wparam,
                            LPARAM lparam);

  bool RegisterWindowClasses();
  bool CreateMainWindow();
  void CreateInitialTab();
  Tab* AddTab(const std::string& url, bool activate, bool focus_address,
              bool focus_page);
  bool CreateShellBrowser();
  HWND CreatePaneWindow(bool visible);
  void ResizeShellBrowser();
  void ResizePageBrowser(Tab* tab);
  void ResizeBrowserToParent(CefRefPtr<CefBrowser> browser, HWND parent);
  void ApplyLayoutToTabs(bool show_active);
  void UpdateActiveWindow(bool focus_page);

  Tab* FindTab(const std::string& tab_id);
  Tab* FindTabByBrowser(CefRefPtr<CefBrowser> browser);
  std::string FindTabIdByBrowser(CefRefPtr<CefBrowser> browser) const;
  Tab* ActiveTab();
  int ActiveTabIndex() const;
  std::string NextTabId();
  bool EnsureTabBrowser(Tab* tab);
  bool BrowserExistsForTab(const Tab& tab) const;
  void LoadUrlInTab(Tab* tab, const std::string& url);
  void FinishInitialTabLoad(Tab* tab, bool force);
  void FocusAddressBar();
  void FocusActivePage();
  void UpdateWindowTitle();
  void DestroyTabBrowser(Tab* tab);
  void CloseTab(const std::string& tab_id);
  void ActivateTab(const std::string& tab_id, bool focus_page);

  // Query handlers.
  void HandleShellQuery(CefRefPtr<CefDictionaryValue> request,
                        CefRefPtr<Callback> callback);
  void HandleCaptureQuery(CefRefPtr<CefBrowser> browser,
                          CefRefPtr<CefFrame> frame,
                          CefRefPtr<CefDictionaryValue> payload,
                          CefRefPtr<Callback> callback);
  CefRefPtr<CefDictionaryValue> MakeShellSnapshot();
  CefRefPtr<CefDictionaryValue> MakeShellUpdates(int after_events,
                                                 int after_network);
  CefRefPtr<CefDictionaryValue> MakeState();
  CefRefPtr<CefListValue> MakeTabsState();
  CefRefPtr<CefDictionaryValue> MakeSuccess();
  CefRefPtr<CefDictionaryValue> MakeError(const std::string& message);

  void HandleInitialLoadTimer();
  void OnPopupQueueMessage();
  void OnClosePageMessage(int browser_id);

  // Screenshots.
  void QueueScreenshot(const std::string& tab_id, const std::string& kind,
                       const std::string& source_event_id, int64_t delay_ms);
  void UpdateScreenshotTimer();
  void HandleScreenshotTimer();
  void RequestScreenshot(const QueuedScreenshot& request);

  // Network capture / CDP.
  int NextCdpId();
  void FinalizePendingNetwork(const std::string& key, const std::string& state);
  void FinalizePendingForTab(const std::string& tab_id,
                             const std::string& state);
  void FinalizeAllPendingNetworks(const std::string& state);
  void ContinueNetworkFinish(const std::string& key);
  void RequestResponseBody(PendingNetwork* pending);
  void HandleNetworkEvent(const std::string& tab_id,
                          const std::string& method,
                          CefRefPtr<CefDictionaryValue> params);
  void HandleNetworkResponseBody(CdpAction* action, bool success,
                                 CefRefPtr<CefDictionaryValue> result);
  void HandleNetworkRequestPostData(CdpAction* action, bool success,
                                    CefRefPtr<CefDictionaryValue> result);
  PendingNetwork* FindPending(const std::string& key);
  static std::string NetworkKey(const std::string& tab_id,
                                const std::string& request_id);
  void MaybeFinishClose();

  // Lifecycle close tracking.
  void BeginCloseApp();
  void FinishClose();
  void OnBrowserDestroyed();

  HINSTANCE instance_ = nullptr;
  HWND main_window_ = nullptr;
  HWND shell_wrapper_ = nullptr;
  CefRefPtr<CefBrowser> shell_browser_;
  CefRefPtr<CefMessageRouterBrowserSide> router_;
  SessionLogger logger_;

  std::vector<Tab> tabs_;
  std::string active_tab_id_;
  int tab_sequence_ = 0;
  bool panel_open_ = true;
  bool layout_known_ = false;
  CefRect page_rect_;
  bool closing_app_ = false;
  bool closing_teardown_ = false;
  bool finish_started_ = false;
  int browser_count_ = 0;

  std::vector<QueuedPopup> queued_popups_;
  bool popup_message_pending_ = false;
  std::vector<QueuedScreenshot> queued_screenshots_;

  std::map<std::string, PendingNetwork> pending_network_;
  std::map<int, CdpAction> cdp_actions_;
  int cdp_id_sequence_ = 0;
};

}  // namespace simbrowser
