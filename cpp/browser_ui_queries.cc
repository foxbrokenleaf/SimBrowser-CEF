#include "browser_manager.h"

#include <windows.h>
#include <shellapi.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <set>
#include <string>
#include <utility>

#include "include/cef_parser.h"
#include "url_utils.h"
#include "util.h"

namespace simbrowser {

namespace {

constexpr size_t kMaxUiEvents = 400;
constexpr size_t kMaxUiNetwork = 300;

const std::set<std::string> kCaptureEventTypes = {
    "click", "dblclick", "auxclick", "contextmenu", "focusin",
    "input", "change",   "submit",   "keydown",    "scroll",
    "copy",  "cut",      "paste"};

const std::set<std::string> kClickCaptureTypes = {
    "click", "dblclick", "auxclick", "contextmenu"};

std::string Trim(std::string value) {
  auto is_space = [](unsigned char ch) { return std::isspace(ch) != 0; };
  while (!value.empty() && is_space(static_cast<unsigned char>(value.front()))) {
    value.erase(value.begin());
  }
  while (!value.empty() && is_space(static_cast<unsigned char>(value.back()))) {
    value.pop_back();
  }
  return value;
}

std::string DictString(CefRefPtr<CefDictionaryValue> dict, const char* key) {
  if (!dict || !dict->HasKey(key) || dict->GetType(key) != VTYPE_STRING) {
    return std::string();
  }
  return dict->GetString(key).ToString();
}

double DictDouble(CefRefPtr<CefDictionaryValue> dict, const char* key,
                  double fallback) {
  if (!dict || !dict->HasKey(key)) return fallback;
  const CefValueType type = dict->GetType(key);
  if (type == VTYPE_INT) return static_cast<double>(dict->GetInt(key));
  if (type == VTYPE_DOUBLE) return dict->GetDouble(key);
  return fallback;
}

int DictInt(CefRefPtr<CefDictionaryValue> dict, const char* key,
            int fallback) {
  if (!dict || !dict->HasKey(key)) return fallback;
  const CefValueType type = dict->GetType(key);
  if (type == VTYPE_INT) return dict->GetInt(key);
  if (type == VTYPE_DOUBLE) return static_cast<int>(dict->GetDouble(key));
  return fallback;
}

bool DictBool(CefRefPtr<CefDictionaryValue> dict, const char* key,
              bool fallback) {
  if (!dict || !dict->HasKey(key) || dict->GetType(key) != VTYPE_BOOL) {
    return fallback;
  }
  return dict->GetBool(key);
}

void AddRecentEvents(CefRefPtr<CefListValue> list, size_t start, size_t end,
                     size_t limit,
                     const std::vector<CefRefPtr<CefDictionaryValue>>& source) {
  if (!list || start >= end || start >= source.size()) return;
  end = std::min(end, source.size());
  if (limit > 0 && end - start > limit) start = end - limit;
  const size_t count = end - start;
  list->SetSize(count);
  for (size_t i = 0; i < count; ++i) {
    CefRefPtr<CefDictionaryValue> item = source[start + i];
    list->SetDictionary(i, item ? item->Copy(false) : MakeDictionary());
  }
}

bool OpenWithShell(const std::string& path) {
  if (path.empty()) return false;
  const std::wstring wide = Utf8ToWide(path);
  const HINSTANCE result =
      ShellExecuteW(nullptr, L"open", wide.c_str(), nullptr, nullptr,
                    SW_SHOWNORMAL);
  return reinterpret_cast<INT_PTR>(result) > 32;
}

}  // namespace

bool BrowserManager::OnQuery(
    CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame, int64_t query_id,
    const CefString& request, bool persistent,
    CefRefPtr<CefMessageRouterBrowserSide::Handler::Callback> callback) {
  (void)query_id;
  (void)persistent;
  if (!callback) return false;
  const std::string text = request.ToString();
  constexpr const char* kShellPrefix = "shell:";
  constexpr const char* kCapturePrefix = "capture:";
  const size_t shell_len = 6;
  const size_t capture_len = 8;

  const bool is_shell = text.compare(0, shell_len, kShellPrefix) == 0;
  const bool is_capture = text.compare(0, capture_len, kCapturePrefix) == 0;
  if (!is_shell && !is_capture) return false;

  if (is_shell) {
    if (!IsShellBrowser(browser)) {
      callback->Failure(0, CefString("权限不足"));
      return true;
    }
    CefRefPtr<CefValue> value = CefParseJSON(
        CefString(text.substr(shell_len)), JSON_PARSER_RFC);
    CefRefPtr<CefDictionaryValue> request_dict =
        value ? value->GetDictionary() : nullptr;
    if (!request_dict) {
      callback->Failure(0, CefString("请求格式错误"));
      return true;
    }
    HandleShellQuery(request_dict, callback);
    return true;
  }

  if (IsShellBrowser(browser)) {
    callback->Failure(0, CefString("权限不足"));
    return true;
  }
  CefRefPtr<CefValue> value = CefParseJSON(
      CefString(text.substr(capture_len)), JSON_PARSER_RFC);
  CefRefPtr<CefDictionaryValue> payload =
      value ? value->GetDictionary() : nullptr;
  if (!payload) {
    callback->Failure(0, CefString("采集数据格式错误"));
    return true;
  }
  HandleCaptureQuery(browser, frame, payload, callback);
  return true;
}

void BrowserManager::OnQueryCanceled(CefRefPtr<CefBrowser> browser,
                                     CefRefPtr<CefFrame> frame,
                                     int64_t query_id) {
  (void)browser;
  (void)frame;
  (void)query_id;
}

CefRefPtr<CefDictionaryValue> BrowserManager::MakeSuccess() {
  CefRefPtr<CefDictionaryValue> result = MakeDictionary();
  result->SetBool("ok", true);
  return result;
}

CefRefPtr<CefDictionaryValue> BrowserManager::MakeError(
    const std::string& message) {
  CefRefPtr<CefDictionaryValue> result = MakeDictionary();
  result->SetBool("ok", false);
  result->SetString("error", ToCefString(message));
  return result;
}

CefRefPtr<CefListValue> BrowserManager::MakeTabsState() {
  CefRefPtr<CefListValue> tabs = MakeList();
  tabs->SetSize(tabs_.size());
  for (size_t i = 0; i < tabs_.size(); ++i) {
    const Tab& tab = tabs_[i];
    CefRefPtr<CefDictionaryValue> entry = MakeDictionary();
    entry->SetString("id", ToCefString(tab.id));
    entry->SetString("title", ToCefString(tab.title));
    entry->SetString("url", ToCefString(tab.url));
    entry->SetBool("loading", tab.loading);
    entry->SetBool("canGoBack", tab.can_go_back);
    entry->SetBool("canGoForward", tab.can_go_forward);
    if (!tab.capture_error.empty()) {
      entry->SetString("captureError", ToCefString(tab.capture_error));
    }
    tabs->SetDictionary(i, entry);
  }
  return tabs;
}

CefRefPtr<CefDictionaryValue> BrowserManager::MakeState() {
  CefRefPtr<CefDictionaryValue> state = MakeDictionary();
  state->SetList("tabs", MakeTabsState());
  state->SetString("activeTabId", ToCefString(active_tab_id_));
  state->SetBool("panelOpen", panel_open_);
  state->SetDictionary("stats", logger_.BuildStatsForUi());
  state->SetString("sessionId", ToCefString(logger_.session_id()));
  state->SetString("sessionDir", ToCefString(logger_.session_dir()));
  return state;
}

CefRefPtr<CefDictionaryValue> BrowserManager::MakeShellSnapshot() {
  CefRefPtr<CefDictionaryValue> result = MakeSuccess();
  const auto& events = logger_.events();
  const auto& network = logger_.network();
  CefRefPtr<CefListValue> event_list = MakeList();
  CefRefPtr<CefListValue> network_list = MakeList();
  AddRecentEvents(event_list, 0, events.size(), kMaxUiEvents, events);
  AddRecentEvents(network_list, 0, network.size(), kMaxUiNetwork, network);
  CefRefPtr<CefDictionaryValue> cursor = MakeDictionary();
  cursor->SetInt("events", static_cast<int>(events.size()));
  cursor->SetInt("network", static_cast<int>(network.size()));
  result->SetDictionary("state", MakeState());
  result->SetList("events", event_list);
  result->SetList("network", network_list);
  result->SetDictionary("cursor", cursor);
  return result;
}

CefRefPtr<CefDictionaryValue> BrowserManager::MakeShellUpdates(
    int after_events, int after_network) {
  CefRefPtr<CefDictionaryValue> result = MakeSuccess();
  const auto& events = logger_.events();
  const auto& network = logger_.network();
  const size_t total_events = events.size();
  const size_t total_network = network.size();
  size_t event_start = static_cast<size_t>(
      std::max(0, std::min(after_events, static_cast<int>(total_events))));
  size_t network_start = static_cast<size_t>(
      std::max(0, std::min(after_network, static_cast<int>(total_network))));
  if (total_events - event_start > kMaxUiEvents) {
    event_start = total_events - kMaxUiEvents;
  }
  if (total_network - network_start > kMaxUiNetwork) {
    network_start = total_network - kMaxUiNetwork;
  }
  CefRefPtr<CefListValue> event_list = MakeList();
  CefRefPtr<CefListValue> network_list = MakeList();
  AddRecentEvents(event_list, event_start, total_events, 0, events);
  AddRecentEvents(network_list, network_start, total_network, 0, network);
  CefRefPtr<CefDictionaryValue> cursor = MakeDictionary();
  cursor->SetInt("events", static_cast<int>(total_events));
  cursor->SetInt("network", static_cast<int>(total_network));
  result->SetDictionary("state", MakeState());
  result->SetList("events", event_list);
  result->SetList("network", network_list);
  result->SetDictionary("cursor", cursor);
  return result;
}

void BrowserManager::HandleShellQuery(
    CefRefPtr<CefDictionaryValue> request, CefRefPtr<Callback> callback) {
  const std::string method = DictString(request, "method");
  CefRefPtr<CefDictionaryValue> params = nullptr;
  if (request->HasKey("params") && request->GetType("params") == VTYPE_DICTIONARY) {
    params = request->GetDictionary("params");
  }
  if (!params) params = MakeDictionary();

  CefRefPtr<CefDictionaryValue> result;
  if (method == "getSnapshot") {
    result = MakeShellSnapshot();
  } else if (method == "getUpdates") {
    result = MakeShellUpdates(DictInt(params, "events", 0),
                              DictInt(params, "network", 0));
  } else if (method == "layout") {
    OnShellLayout(DictDouble(params, "x", 0.0),
                  DictDouble(params, "y", 0.0),
                  DictDouble(params, "width", 0.0),
                  DictDouble(params, "height", 0.0),
                  DictDouble(params, "dpr", 1.0));
    result = MakeSuccess();
  } else if (method == "navigate") {
    Tab* tab = FindTab(DictString(params, "tabId"));
    if (!tab) {
      result = MakeError("标签页不存在");
    } else {
      const std::string input = DictString(params, "input");
      const AddressResult resolved = ResolveAddress(input);
      if (!resolved.ok) {
        result = MakeError(resolved.error);
      } else {
        CefRefPtr<CefDictionaryValue> data = MakeDictionary();
        data->SetString("input", ToCefString(Trim(input)));
        data->SetString("resolved", ToCefString(resolved.url));
        data->SetString("kind", ToCefString(resolved.kind));
        logger_.RecordEvent("address", tab->id, tab->url, tab->title, data);
        tab->url = resolved.url;
        tab->focus_address_on_ready = false;
        tab->focus_page_on_ready = true;
        if (tab->browser) {
          if (!tab->initial_load_done) {
            tab->pending_url = resolved.url;
          } else {
            LoadUrlInTab(tab, resolved.url);
          }
        } else {
          tab->pending_url = resolved.url;
          if (layout_known_) EnsureTabBrowser(tab);
        }
        if (tab->id == active_tab_id_) FocusActivePage();
        result = MakeSuccess();
        result->SetString("url", ToCefString(resolved.url));
        result->SetString("kind", ToCefString(resolved.kind));
      }
    }
  } else if (method == "goBack" || method == "goForward") {
    Tab* tab = FindTab(DictString(params, "tabId"));
    if (!tab || !tab->browser) {
      result = MakeError("标签页或页面尚未就绪");
    } else {
      const bool back = method == "goBack";
      if (back ? tab->browser->CanGoBack() : tab->browser->CanGoForward()) {
        if (back) {
          tab->browser->GoBack();
        } else {
          tab->browser->GoForward();
        }
        if (tab->id == active_tab_id_) FocusActivePage();
        result = MakeSuccess();
      } else {
        result = MakeError(back ? "没有可后退的历史记录" : "没有可前进的历史记录");
      }
    }
  } else if (method == "reload") {
    Tab* tab = FindTab(DictString(params, "tabId"));
    if (!tab || !tab->browser) {
      result = MakeError("标签页或页面尚未就绪");
    } else {
      tab->browser->Reload();
      if (tab->id == active_tab_id_) FocusActivePage();
      result = MakeSuccess();
    }
  } else if (method == "stop") {
    Tab* tab = FindTab(DictString(params, "tabId"));
    if (!tab || !tab->browser) {
      result = MakeError("标签页或页面尚未就绪");
    } else {
      tab->browser->StopLoad();
      result = MakeSuccess();
    }
  } else if (method == "home") {
    Tab* tab = FindTab(DictString(params, "tabId"));
    if (!tab) {
      result = MakeError("标签页不存在");
    } else {
      tab->url = "about:blank";
      tab->pending_url.clear();
      if (tab->browser && tab->initial_load_done) {
        LoadUrlInTab(tab, "about:blank");
      } else if (layout_known_) {
        LoadUrlInTab(tab, "about:blank");
      }
      if (tab->id == active_tab_id_) FocusActivePage();
      result = MakeSuccess();
    }
  } else if (method == "newTab") {
    Tab* tab = AddTab("about:blank", true, true, false);
    if (!tab) {
      result = MakeError("应用正在关闭");
    } else {
      result = MakeSuccess();
    }
  } else if (method == "closeTab") {
    const std::string tab_id = DictString(params, "tabId");
    if (!FindTab(tab_id)) {
      result = MakeError("标签页不存在");
    } else {
      CloseTab(tab_id);
      result = MakeSuccess();
    }
  } else if (method == "activateTab") {
    const std::string tab_id = DictString(params, "tabId");
    if (!FindTab(tab_id)) {
      result = MakeError("标签页不存在");
    } else {
      ActivateTab(tab_id, true);
      result = MakeSuccess();
    }
  } else if (method == "togglePanel") {
    panel_open_ = !panel_open_;
    result = MakeSuccess();
  } else if (method == "focusAddress") {
    FocusAddressBar();
    result = MakeSuccess();
  } else if (method == "openLogsFolder") {
    if (logger_.session_dir().empty() || !OpenWithShell(logger_.session_dir())) {
      result = MakeError("无法打开日志目录");
    } else {
      result = MakeSuccess();
    }
  } else if (method == "openNetworkMarkdown") {
    if (!logger_.GenerateNetworkMarkdown() ||
        !OpenWithShell(JoinPath(logger_.session_dir(), "network.md"))) {
      const std::string error = logger_.last_markdown_error().empty()
                                    ? "无法打开网络 Markdown"
                                    : logger_.last_markdown_error();
      result = MakeError(error);
    } else {
      result = MakeSuccess();
    }
  } else if (method == "openReport") {
    if (!logger_.GenerateNetworkMarkdown() || !logger_.GenerateReport() ||
        !OpenWithShell(JoinPath(logger_.session_dir(), "report.html"))) {
      const std::string error = logger_.last_report_error().empty()
                                    ? "无法打开审查报告"
                                    : logger_.last_report_error();
      result = MakeError(error);
    } else {
      result = MakeSuccess();
    }
  } else {
    result = MakeError("未知的界面操作：" + method);
  }

  callback->Success(CefString(JsonFromDictionary(result)));
}

void BrowserManager::HandleCaptureQuery(
    CefRefPtr<CefBrowser> browser, CefRefPtr<CefFrame> frame,
    CefRefPtr<CefDictionaryValue> payload, CefRefPtr<Callback> callback) {
  Tab* tab = FindTabByBrowser(browser);
  if (!tab) {
    callback->Success(CefString("{}"));
    return;
  }
  const std::string kind = DictString(payload, "kind");
  if (!kCaptureEventTypes.count(kind)) {
    callback->Success(CefString("{}"));
    return;
  }
  const std::string url = DictString(payload, "url");
  const std::string title = DictString(payload, "title");
  const std::string timestamp = DictString(payload, "ts");
  CefRefPtr<CefDictionaryValue> data = nullptr;
  if (payload->HasKey("data") && payload->GetType("data") == VTYPE_DICTIONARY) {
    data = payload->GetDictionary("data");
  }
  if (!data) data = MakeDictionary();
  if (frame && !frame->IsMain()) {
    data->SetString("tabUrl", ToCefString(tab->url));
    data->SetString("tabTitle", ToCefString(tab->title));
  }
  const std::string event_id =
      logger_.RecordEvent(kind, tab->id, url,
                          title.empty() ? tab->title : title, data, timestamp);
  if (!event_id.empty() && kClickCaptureTypes.count(kind)) {
    QueueScreenshot(tab->id, "click", event_id, 60);
  }
  callback->Success(CefString("{}"));
}

}  // namespace simbrowser
