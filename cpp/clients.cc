#include "clients.h"

#include "browser_manager.h"

namespace simbrowser {

bool ShellClient::OnProcessMessageReceived(
    CefRefPtr<CefBrowser> browser,
    CefRefPtr<CefFrame> frame,
    CefProcessId source_process,
    CefRefPtr<CefProcessMessage> message) {
  return manager_->RouteRendererMessage(browser, frame, source_process, message);
}

void ShellClient::OnAfterCreated(CefRefPtr<CefBrowser> browser) {
  manager_->OnShellCreated(browser);
}

void ShellClient::OnBeforeClose(CefRefPtr<CefBrowser> browser) {
  manager_->OnShellBeforeClose(browser);
}

bool ShellClient::OnPreKeyEvent(CefRefPtr<CefBrowser> browser,
                                const CefKeyEvent& event,
                                CefEventHandle os_event,
                                bool* is_keyboard_shortcut) {
  return manager_->HandleKeyboardShortcut(browser, event, is_keyboard_shortcut);
}

bool PageClient::OnProcessMessageReceived(
    CefRefPtr<CefBrowser> browser,
    CefRefPtr<CefFrame> frame,
    CefProcessId source_process,
    CefRefPtr<CefProcessMessage> message) {
  return manager_->RouteRendererMessage(browser, frame, source_process, message);
}

void PageClient::OnAfterCreated(CefRefPtr<CefBrowser> browser) {
  manager_->OnPageCreated(tab_id_, browser);
  devtools_registration_ =
      browser->GetHost()->AddDevToolsMessageObserver(this);
  manager_->EnableNetworkCapture(tab_id_);
}

bool PageClient::DoClose(CefRefPtr<CefBrowser> browser) {
  manager_->DoPageClose(browser);
  // Returning true prevents CEF from sending WM_CLOSE to the shared parent.
  // The manager tears the pane down by destroying its wrapper window.
  return true;
}

void PageClient::OnBeforeClose(CefRefPtr<CefBrowser> browser) {
  devtools_registration_ = nullptr;
  manager_->OnPageBeforeClose(tab_id_, browser);
}

bool PageClient::OnBeforePopup(
    CefRefPtr<CefBrowser> browser,
    CefRefPtr<CefFrame> frame,
    int popup_id,
    const CefString& target_url,
    const CefString& target_frame_name,
    WindowOpenDisposition target_disposition,
    bool user_gesture,
    const CefPopupFeatures& popup_features,
    CefWindowInfo& window_info,
    CefRefPtr<CefClient>& client,
    CefBrowserSettings& settings,
    CefRefPtr<CefDictionaryValue>& extra_info,
    bool* no_javascript_access) {
  (void)frame;
  (void)popup_id;
  (void)target_frame_name;
  (void)target_disposition;
  (void)popup_features;
  (void)window_info;
  (void)client;
  (void)settings;
  (void)extra_info;
  (void)no_javascript_access;
  manager_->OnPageBeforePopup(tab_id_, target_url);
  return true;
}

void PageClient::OnTitleChange(CefRefPtr<CefBrowser> browser,
                               const CefString& title) {
  manager_->OnPageTitle(tab_id_, title);
}

void PageClient::OnAddressChange(CefRefPtr<CefBrowser> browser,
                                 CefRefPtr<CefFrame> frame,
                                 const CefString& url) {
  if (frame && frame->IsMain()) {
    manager_->OnPageAddress(tab_id_, url);
  }
}

bool PageClient::OnConsoleMessage(CefRefPtr<CefBrowser> browser,
                                  cef_log_severity_t level,
                                  const CefString& message,
                                  const CefString& source,
                                  int line) {
  manager_->OnPageConsole(tab_id_, static_cast<int>(level), message, source,
                          line);
  return true;
}

void PageClient::OnLoadingStateChange(CefRefPtr<CefBrowser> browser,
                                      bool isLoading,
                                      bool canGoBack,
                                      bool canGoForward) {
  manager_->OnPageLoading(tab_id_, isLoading, canGoBack, canGoForward);
}

void PageClient::OnLoadEnd(CefRefPtr<CefBrowser> browser,
                           CefRefPtr<CefFrame> frame,
                           int http_status_code) {
  (void)http_status_code;
  if (frame && frame->IsMain()) {
    manager_->OnPageLoadEnd(tab_id_, frame->GetURL());
  }
}

void PageClient::OnLoadError(CefRefPtr<CefBrowser> browser,
                             CefRefPtr<CefFrame> frame,
                             ErrorCode error_code,
                             const CefString& error_text,
                             const CefString& failed_url) {
  if (frame && frame->IsMain()) {
    manager_->OnPageLoadError(tab_id_, static_cast<int>(error_code), error_text,
                              failed_url);
  }
}

bool PageClient::OnPreKeyEvent(CefRefPtr<CefBrowser> browser,
                               const CefKeyEvent& event,
                               CefEventHandle os_event,
                               bool* is_keyboard_shortcut) {
  return manager_->HandleKeyboardShortcut(browser, event, is_keyboard_shortcut);
}

void PageClient::OnDevToolsEvent(CefRefPtr<CefBrowser> browser,
                                 const CefString& method,
                                 const void* params,
                                 size_t params_size) {
  manager_->OnPageDevToolsEvent(tab_id_, method, params, params_size);
}

void PageClient::OnDevToolsMethodResult(CefRefPtr<CefBrowser> browser,
                                        int message_id,
                                        bool success,
                                        const void* result,
                                        size_t result_size) {
  manager_->OnPageDevToolsMethodResult(tab_id_, message_id, success, result,
                                       result_size);
}

}  // namespace simbrowser
