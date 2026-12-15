#include "browser_manager.h"

#include <algorithm>
#include <climits>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <utility>
#include <vector>

#include "include/cef_parser.h"
#include "util.h"

namespace simbrowser {

namespace {

constexpr size_t kMaxSavedBodyBytes = 16u * 1024u * 1024u;
constexpr size_t kMaxBodyPreviewChars = 3000u;
constexpr int kNetworkBufferTotal = 128 * 1024 * 1024;
constexpr int kNetworkBufferPerResource = 16 * 1024 * 1024;
constexpr int kMaxPostDataSize = 64 * 1024;

std::string DictString(CefRefPtr<CefDictionaryValue> dict, const char* key) {
  if (!dict || !dict->HasKey(key) || dict->GetType(key) != VTYPE_STRING) {
    return std::string();
  }
  return dict->GetString(key).ToString();
}

bool DictBool(CefRefPtr<CefDictionaryValue> dict, const char* key,
              bool fallback = false) {
  if (!dict || !dict->HasKey(key) || dict->GetType(key) != VTYPE_BOOL) {
    return fallback;
  }
  return dict->GetBool(key);
}

bool DictNumber(CefRefPtr<CefDictionaryValue> dict, const char* key,
                double* value) {
  if (!dict || !dict->HasKey(key)) return false;
  const CefValueType type = dict->GetType(key);
  if (type == VTYPE_INT) {
    *value = static_cast<double>(dict->GetInt(key));
    return true;
  }
  if (type == VTYPE_DOUBLE) {
    *value = dict->GetDouble(key);
    return true;
  }
  return false;
}

bool GetIntField(CefRefPtr<CefDictionaryValue> dict, const char* key,
                 int* value) {
  double number = 0.0;
  if (!DictNumber(dict, key, &number)) return false;
  *value = static_cast<int>(number);
  return true;
}

CefRefPtr<CefDictionaryValue> DictField(CefRefPtr<CefDictionaryValue> dict,
                                        const char* key) {
  if (!dict || !dict->HasKey(key) || dict->GetType(key) != VTYPE_DICTIONARY) {
    return nullptr;
  }
  return dict->GetDictionary(key);
}

CefRefPtr<CefListValue> ListField(CefRefPtr<CefDictionaryValue> dict,
                                  const char* key) {
  if (!dict || !dict->HasKey(key) || dict->GetType(key) != VTYPE_LIST) {
    return nullptr;
  }
  return dict->GetList(key);
}

CefRefPtr<CefDictionaryValue> EmptyDictionary() { return MakeDictionary(); }

bool ReadPngSize(const std::string& bytes, int* width, int* height) {
  if (!width || !height || bytes.size() < 24) return false;
  static const unsigned char signature[] = {0x89, 'P', 'N', 'G',
                                            0x0d, 0x0a, 0x1a, 0x0a};
  if (std::memcmp(bytes.data(), signature, sizeof(signature)) != 0) {
    return false;
  }
  if (std::memcmp(bytes.data() + 12, "IHDR", 4) != 0) return false;
  const unsigned char* data =
      reinterpret_cast<const unsigned char*>(bytes.data()) + 16;
  *width = (static_cast<int>(data[0]) << 24) |
           (static_cast<int>(data[1]) << 16) |
           (static_cast<int>(data[2]) << 8) | static_cast<int>(data[3]);
  *height = (static_cast<int>(data[4]) << 24) |
            (static_cast<int>(data[5]) << 16) |
            (static_cast<int>(data[6]) << 8) | static_cast<int>(data[7]);
  return *width > 0 && *height > 0;
}

std::string ErrorMessageFromResult(CefRefPtr<CefDictionaryValue> result) {
  if (!result) return std::string();
  std::string message = DictString(result, "message");
  if (!message.empty()) return message;
  const std::string data = DictString(result, "data");
  return data;
}

void SetNumber(CefRefPtr<CefDictionaryValue> dict, const char* key,
               double value) {
  if (std::floor(value) == value && value >= -2147483648.0 &&
      value <= 2147483647.0) {
    dict->SetInt(key, static_cast<int>(value));
  } else {
    dict->SetDouble(key, value);
  }
}

std::string FormatStackTrace(CefRefPtr<CefDictionaryValue> stack_trace) {
  CefRefPtr<CefListValue> frames = ListField(stack_trace, "callFrames");
  if (!frames || frames->GetSize() == 0) return std::string();
  const size_t count = std::min<size_t>(frames->GetSize(), 12);
  std::string output;
  for (size_t i = 0; i < count; ++i) {
    if (frames->GetType(i) != VTYPE_DICTIONARY) continue;
    CefRefPtr<CefDictionaryValue> frame = frames->GetDictionary(i);
    const std::string name = DictString(frame, "functionName");
    const std::string url = DictString(frame, "url");
    int line = 0;
    int column = 0;
    GetIntField(frame, "lineNumber", &line);
    GetIntField(frame, "columnNumber", &column);
    if (!output.empty()) output += "\n";
    output += "at " + (name.empty() ? std::string("<anonymous>") : name) +
              " (" + (url.empty() ? std::string("?") : url) + ":" +
              std::to_string(line + 1) + ":" + std::to_string(column + 1) +
              ")";
  }
  return output;
}

void ApplyResponseFields(CefRefPtr<CefDictionaryValue> record,
                         CefRefPtr<CefDictionaryValue> response,
                         bool set_headers) {
  if (!response) return;
  double status = 0.0;
  if (DictNumber(response, "status", &status)) {
    record->SetInt("status", static_cast<int>(status));
  }
  const std::string status_text = DictString(response, "statusText");
  record->SetString("statusText", ToCefString(status_text));
  if (set_headers) {
    CefRefPtr<CefDictionaryValue> headers = DictField(response, "headers");
    record->SetDictionary("responseHeaders",
                          headers ? headers->Copy(false) : MakeDictionary());
  }
  const std::string mime = DictString(response, "mimeType");
  record->SetString("mimeType", ToCefString(mime));
  const std::string protocol = DictString(response, "protocol");
  record->SetString("protocol", ToCefString(protocol));
  const std::string remote_ip = DictString(response, "remoteIPAddress");
  record->SetString("remoteIPAddress", ToCefString(remote_ip));
  double remote_port = 0.0;
  if (DictNumber(response, "remotePort", &remote_port)) {
    record->SetInt("remotePort", static_cast<int>(remote_port));
  } else {
    record->SetNull("remotePort");
  }
  record->SetBool("fromDiskCache", DictBool(response, "fromDiskCache"));
  record->SetBool("fromServiceWorker", DictBool(response, "fromServiceWorker"));
  double encoded = 0.0;
  if (DictNumber(response, "encodedDataLength", &encoded)) {
    record->SetDouble("encodedDataLength", encoded);
  }
  CefRefPtr<CefDictionaryValue> timing = DictField(response, "timing");
  if (timing) {
    record->SetDictionary("assetTiming", timing);
  }
}

}  // namespace

int BrowserManager::NextCdpId() { return ++cdp_id_sequence_; }

std::string BrowserManager::NetworkKey(const std::string& tab_id,
                                       const std::string& request_id) {
  return tab_id + "\n" + request_id;
}

BrowserManager::PendingNetwork* BrowserManager::FindPending(
    const std::string& key) {
  auto it = pending_network_.find(key);
  if (it == pending_network_.end()) return nullptr;
  return &it->second;
}

void BrowserManager::EnableNetworkCapture(const std::string& tab_id) {
  if (closing_app_) return;
  Tab* tab = FindTab(tab_id);
  if (!tab || !tab->browser) return;
  CefRefPtr<CefBrowserHost> host = tab->browser->GetHost();
  if (!host) return;

  host->ExecuteDevToolsMethod(NextCdpId(), ToCefString("Page.enable"),
                              MakeDictionary());
  const std::string shell_dir =
      JoinPath(JoinPath(ExeDirectoryUtf8(), "web"), "shell");
  const std::string capture_path = JoinPath(shell_dir, "capture.js");
  std::string capture_source;
  if (ReadTextFile(capture_path, &capture_source) &&
      !capture_source.empty()) {
    CefRefPtr<CefDictionaryValue> inject = MakeDictionary();
    inject->SetString("source", ToCefString(capture_source));
    host->ExecuteDevToolsMethod(
        NextCdpId(), ToCefString("Page.addScriptToEvaluateOnNewDocument"),
        inject);
  } else {
    tab->capture_error = "缺少页面采集脚本 web\\shell\\capture.js";
  }

  // CEF paints about:blank with a dark default surface. Setting the document
  // colors makes a fresh tab look like a normal browser instead of a black
  // rectangle. runImmediately applies it to the already-loaded initial blank
  // page as well as to future top-level about:blank documents.
  const std::string blank_path = JoinPath(shell_dir, "blank.js");
  std::string blank_source;
  if (ReadTextFile(blank_path, &blank_source) && !blank_source.empty()) {
    CefRefPtr<CefDictionaryValue> inject_blank = MakeDictionary();
    inject_blank->SetString("source", ToCefString(blank_source));
    inject_blank->SetBool("runImmediately", true);
    host->ExecuteDevToolsMethod(
        NextCdpId(), ToCefString("Page.addScriptToEvaluateOnNewDocument"),
        inject_blank);
  }

  CefRefPtr<CefDictionaryValue> params = MakeDictionary();
  params->SetInt("maxTotalBufferSize", kNetworkBufferTotal);
  params->SetInt("maxResourceBufferSize", kNetworkBufferPerResource);
  params->SetInt("maxPostDataSize", kMaxPostDataSize);
  const int network_id =
      host->ExecuteDevToolsMethod(NextCdpId(), ToCefString("Network.enable"),
                                  params);
  if (network_id == 0) {
    tab->capture_error = "无法启用网络抓包";
    return;
  }
  host->ExecuteDevToolsMethod(NextCdpId(), ToCefString("Runtime.enable"),
                              MakeDictionary());
}

void BrowserManager::OnPageDevToolsEvent(const std::string& tab_id,
                                         const CefString& method,
                                         const void* params,
                                         size_t params_size) {
  Tab* tab = FindTab(tab_id);
  if (!tab) return;
  CefRefPtr<CefDictionaryValue> params_dict = MakeDictionary();
  if (params && params_size > 0) {
    CefRefPtr<CefValue> value =
        CefParseJSON(params, params_size, JSON_PARSER_RFC);
    if (value && value->GetType() == VTYPE_DICTIONARY) {
      params_dict = value->GetDictionary();
    }
  }
  HandleNetworkEvent(tab_id, method.ToString(), params_dict);
}

void BrowserManager::HandleNetworkEvent(
    const std::string& tab_id, const std::string& method,
    CefRefPtr<CefDictionaryValue> params) {
  Tab* tab = FindTab(tab_id);
  if (!tab) return;

  if (method == "Network.requestWillBeSent") {
    const std::string request_id = DictString(params, "requestId");
    if (request_id.empty()) return;
    const std::string key = NetworkKey(tab_id, request_id);
    PendingNetwork* existing = FindPending(key);
    if (existing) {
      if (CefRefPtr<CefDictionaryValue> redirect =
              DictField(params, "redirectResponse")) {
        PendingNetwork* pending = existing;
        pending->finish_ms = NowUnixMs();
        pending->failed = false;
        ApplyResponseFields(pending->record, redirect,
                            !pending->has_response_headers_extra);
        if (pending->has_status_extra) {
          pending->record->SetInt("status", pending->status_extra);
        }
        FinalizePendingNetwork(key, "redirect");
      } else {
        FinalizePendingNetwork(key, "incomplete");
      }
    }

    CefRefPtr<CefDictionaryValue> request = DictField(params, "request");
    if (!request) request = MakeDictionary();
    CefRefPtr<CefDictionaryValue> initiator = DictField(params, "initiator");
    if (!initiator) initiator = MakeDictionary();

    std::string initiator_url = DictString(initiator, "url");
    if (initiator_url.empty()) {
      CefRefPtr<CefDictionaryValue> stack =
          DictField(initiator, "stack");
      CefRefPtr<CefListValue> frames = ListField(stack, "callFrames");
      if (frames && frames->GetSize() > 0 &&
          frames->GetType(0) == VTYPE_DICTIONARY) {
        initiator_url =
            DictString(frames->GetDictionary(0), "url");
      }
    }

    const std::string url = DictString(request, "url");
    const std::string http_method = DictString(request, "method");
    const std::string resource_type = DictString(params, "type");
    const std::string document_url = DictString(params, "documentURL");
    const std::string frame_id = DictString(params, "frameId");
    const int64_t now = NowUnixMs();

    CefRefPtr<CefDictionaryValue> record = MakeDictionary();
    record->SetString("id", ToCefString(logger_.ReserveNetworkId()));
    record->SetString("ts", ToCefString(IsoFromUnixMs(now)));
    record->SetString("finishedAt", ToCefString(""));
    record->SetString("state", ToCefString("incomplete"));
    record->SetDouble("durationMs", 0.0);
    record->SetString("tabId", ToCefString(tab_id));
    record->SetString("requestId", ToCefString(request_id));
    record->SetString("method", ToCefString(http_method.empty() ? "GET" : http_method));
    record->SetString("url", ToCefString(url));
    record->SetString("resourceType",
                      ToCefString(resource_type.empty() ? "Other" : resource_type));
    record->SetString("pageUrl",
                      ToCefString(document_url.empty() ? tab->url : document_url));
    record->SetString("initiatorType", ToCefString(DictString(initiator, "type")));
    record->SetString("initiatorUrl", ToCefString(initiator_url));
    record->SetString("documentURL", ToCefString(document_url));
    record->SetString("frameId", ToCefString(frame_id));
    record->SetNull("status");
    record->SetString("statusText", ToCefString(""));
    record->SetString("mimeType", ToCefString(""));
    record->SetString("protocol", ToCefString(""));
    record->SetString("remoteIPAddress", ToCefString(""));
    record->SetNull("remotePort");
    record->SetBool("fromDiskCache", false);
    record->SetBool("fromServiceWorker", false);
    record->SetNull("encodedDataLength");
    record->SetNull("bodyFile");
    record->SetNull("bodySize");
    record->SetBool("bodyBase64", false);
    record->SetString("bodyPreview", ToCefString(""));
    record->SetBool("bodyPreviewTruncated", false);
    record->SetString("bodyError", ToCefString(""));
    record->SetNull("failure");
    record->SetNull("assetTiming");
    record->SetString("postData", ToCefString(DictString(request, "postData")));
    record->SetBool("hasPostData", DictBool(request, "hasPostData"));
    record->SetDictionary("requestHeaders", EmptyDictionary());
    record->SetDictionary("responseHeaders", EmptyDictionary());

    CefRefPtr<CefDictionaryValue> headers = DictField(request, "headers");
    PendingNetwork pending;
    pending.record = record;
    pending.tab_id = tab_id;
    pending.request_id = request_id;
    pending.key = key;
    pending.method = http_method.empty() ? "GET" : http_method;
    pending.start_ms = now;
    if (headers) record->SetDictionary("requestHeaders", headers);
    pending_network_[key] = std::move(pending);
    return;
  }

  if (method == "Network.requestWillBeSentExtraInfo") {
    const std::string request_id = DictString(params, "requestId");
    if (request_id.empty()) return;
    PendingNetwork* pending = FindPending(NetworkKey(tab_id, request_id));
    if (!pending) return;
    CefRefPtr<CefDictionaryValue> headers = DictField(params, "headers");
    if (headers) {
      pending->record->SetDictionary("requestHeaders", headers);
    }
    return;
  }

  if (method == "Network.responseReceivedExtraInfo") {
    const std::string request_id = DictString(params, "requestId");
    if (request_id.empty()) return;
    PendingNetwork* pending = FindPending(NetworkKey(tab_id, request_id));
    if (!pending) return;
    CefRefPtr<CefDictionaryValue> headers = DictField(params, "headers");
    if (headers) {
      pending->has_response_headers_extra = true;
      pending->record->SetDictionary("responseHeaders", headers);
    }
    int status = 0;
    if (GetIntField(params, "statusCode", &status)) {
      pending->has_status_extra = true;
      pending->status_extra = status;
      pending->record->SetInt("status", status);
    }
    return;
  }

  if (method == "Network.responseReceived") {
    const std::string request_id = DictString(params, "requestId");
    if (request_id.empty()) return;
    PendingNetwork* pending = FindPending(NetworkKey(tab_id, request_id));
    if (!pending) return;
    CefRefPtr<CefDictionaryValue> response = DictField(params, "response");
    if (!response) return;

    double status = 0.0;
    if (!pending->has_status_extra && DictNumber(response, "status", &status)) {
      pending->record->SetInt("status", static_cast<int>(status));
    }
    pending->record->SetString("statusText",
                               ToCefString(DictString(response, "statusText")));
    if (!pending->has_response_headers_extra) {
      CefRefPtr<CefDictionaryValue> headers = DictField(response, "headers");
      if (headers) {
        pending->record->SetDictionary("responseHeaders", headers);
      }
    }
    pending->record->SetString("mimeType",
                               ToCefString(DictString(response, "mimeType")));
    pending->record->SetString("protocol",
                               ToCefString(DictString(response, "protocol")));
    pending->record->SetString(
        "remoteIPAddress",
        ToCefString(DictString(response, "remoteIPAddress")));
    double remote_port = 0.0;
    if (DictNumber(response, "remotePort", &remote_port)) {
      pending->record->SetInt("remotePort", static_cast<int>(remote_port));
    } else {
      pending->record->SetNull("remotePort");
    }
    pending->record->SetBool("fromDiskCache",
                             DictBool(response, "fromDiskCache"));
    pending->record->SetBool("fromServiceWorker",
                             DictBool(response, "fromServiceWorker"));
    CefRefPtr<CefDictionaryValue> timing = DictField(response, "timing");
    if (timing) pending->record->SetDictionary("assetTiming", timing);
    const std::string response_type = DictString(params, "type");
    if (!response_type.empty()) {
      pending->record->SetString("resourceType",
                                 ToCefString(response_type));
    }
    double encoded_length = 0.0;
    if (DictNumber(response, "encodedDataLength", &encoded_length)) {
      pending->record->SetDouble("encodedDataLength", encoded_length);
    }
    return;
  }

  if (method == "Network.loadingFinished") {
    const std::string request_id = DictString(params, "requestId");
    if (request_id.empty()) return;
    const std::string key = NetworkKey(tab_id, request_id);
    PendingNetwork* pending = FindPending(key);
    if (!pending) return;
    pending->finish_ms = NowUnixMs();
    pending->finished = true;
    double encoded = 0.0;
    if (DictNumber(params, "encodedDataLength", &encoded)) {
      pending->record->SetDouble("encodedDataLength", encoded);
    }
    ContinueNetworkFinish(key);
    return;
  }

  if (method == "Network.loadingFailed") {
    const std::string request_id = DictString(params, "requestId");
    if (request_id.empty()) return;
    const std::string key = NetworkKey(tab_id, request_id);
    PendingNetwork* pending = FindPending(key);
    if (!pending) return;
    pending->finish_ms = NowUnixMs();
    pending->finished = true;
    pending->failed = true;
    CefRefPtr<CefDictionaryValue> failure = MakeDictionary();
    std::string error_text = DictString(params, "errorText");
    if (error_text.empty()) error_text = "请求失败";
    failure->SetString("errorText", ToCefString(error_text));
    failure->SetBool("canceled", DictBool(params, "canceled"));
    const std::string blocked = DictString(params, "blockedReason");
    if (!blocked.empty()) {
      failure->SetString("blockedReason", ToCefString(blocked));
    }
    pending->record->SetDictionary("failure", failure);
    ContinueNetworkFinish(key);
    return;
  }

  if (method == "Runtime.exceptionThrown") {
    CefRefPtr<CefDictionaryValue> details =
        DictField(params, "exceptionDetails");
    if (!details) return;
    CefRefPtr<CefDictionaryValue> exception = DictField(details, "exception");
    std::string description = DictString(exception, "description");
    if (description.empty()) {
      description = DictString(exception, "value");
    }
    std::string text = DictString(details, "text");
    if (text.empty()) text = "未捕获异常";
    CefRefPtr<CefDictionaryValue> stack = DictField(details, "stackTrace");
    CefRefPtr<CefDictionaryValue> data = MakeDictionary();
    data->SetString("text", ToCefString(text));
    data->SetString("exception", ToCefString(description));
    data->SetString("url", ToCefString(DictString(details, "url")));
    int line = 0;
    if (GetIntField(details, "lineNumber", &line)) {
      data->SetInt("lineNumber", line);
    }
    int column = 0;
    if (GetIntField(details, "columnNumber", &column)) {
      data->SetInt("columnNumber", column);
    }
    const std::string stack_text = FormatStackTrace(stack);
    if (!stack_text.empty()) {
      data->SetString("stackTrace", ToCefString(stack_text));
    }
    logger_.RecordEvent("exception", tab_id, tab->url, tab->title, data);
    return;
  }
}

void BrowserManager::ContinueNetworkFinish(const std::string& key) {
  PendingNetwork* pending = FindPending(key);
  if (!pending || !pending->record) return;

  if (!pending->post_data_done) {
    if (!pending->post_data_requested) {
      const std::string post_data = DictString(pending->record, "postData");
      const bool has_post_data = DictBool(pending->record, "hasPostData");
      if (has_post_data && post_data.empty()) {
        Tab* tab = FindTab(pending->tab_id);
        if (tab && tab->browser) {
          CefRefPtr<CefDictionaryValue> params = MakeDictionary();
          params->SetString("requestId", ToCefString(pending->request_id));
          const int id = tab->browser->GetHost()->ExecuteDevToolsMethod(
              NextCdpId(), ToCefString("Network.getRequestPostData"), params);
          if (id != 0) {
            CdpAction action;
            action.type = CdpAction::Type::GetRequestPostData;
            action.network_key = key;
            action.tab_id = pending->tab_id;
            cdp_actions_[id] = std::move(action);
            pending->post_data_requested = true;
            return;
          }
        }
      }
      pending->post_data_done = true;
    } else {
      return;
    }
  }

  if (pending->failed) {
    FinalizePendingNetwork(key, "failed");
    return;
  }

  RequestResponseBody(pending);
}

void BrowserManager::RequestResponseBody(PendingNetwork* pending) {
  if (!pending || !pending->record || pending->body_requested ||
      pending->body_skipped) {
    return;
  }
  const std::string method = DictString(pending->record, "method");
  double status = 0.0;
  DictNumber(pending->record, "status", &status);
  const int status_code = static_cast<int>(status);
  const bool skip_body = method == "HEAD" || status_code == 204 ||
                         status_code == 205 || status_code == 304;
  if (skip_body) {
    pending->body_skipped = true;
    FinalizePendingNetwork(pending->key, "complete");
    return;
  }
  Tab* tab = FindTab(pending->tab_id);
  if (!tab || !tab->browser) return;
  CefRefPtr<CefDictionaryValue> params = MakeDictionary();
  params->SetString("requestId", ToCefString(pending->request_id));
  const int id = tab->browser->GetHost()->ExecuteDevToolsMethod(
      NextCdpId(), ToCefString("Network.getResponseBody"), params);
  if (id == 0) {
    pending->record->SetString("bodyError",
                               ToCefString("无法读取响应正文"));
    FinalizePendingNetwork(pending->key, "complete");
    return;
  }
  CdpAction action;
  action.type = CdpAction::Type::GetResponseBody;
  action.network_key = pending->key;
  action.tab_id = pending->tab_id;
  cdp_actions_[id] = std::move(action);
  pending->body_requested = true;
}

void BrowserManager::FinalizePendingNetwork(const std::string& key,
                                            const std::string& state) {
  auto it = pending_network_.find(key);
  if (it == pending_network_.end()) return;
  PendingNetwork pending = std::move(it->second);
  pending_network_.erase(it);

  CefRefPtr<CefDictionaryValue> record = pending.record;
  if (record) {
    if (pending.has_status_extra) {
      record->SetInt("status", pending.status_extra);
    }
    const int64_t finish = pending.finish_ms > 0 ? pending.finish_ms
                                                  : NowUnixMs();
    const int64_t duration = std::max<int64_t>(0, finish - pending.start_ms);
    record->SetString("finishedAt", ToCefString(IsoFromUnixMs(finish)));
    record->SetDouble("durationMs", static_cast<double>(duration));
    if (!state.empty()) {
      record->SetString("state", ToCefString(state));
    } else {
      record->SetString("state",
                        ToCefString(pending.failed ? "failed" : "complete"));
    }
    if (pending.failed && !record->HasKey("failure")) {
      CefRefPtr<CefDictionaryValue> failure = MakeDictionary();
      failure->SetString("errorText", ToCefString("请求失败"));
      record->SetDictionary("failure", failure);
    }
    if (logger_.accepting()) {
      logger_.AddNetworkRecord(record);
    }
  }

  for (auto action_it = cdp_actions_.begin();
       action_it != cdp_actions_.end();) {
    if (action_it->second.network_key == key) {
      action_it = cdp_actions_.erase(action_it);
    } else {
      ++action_it;
    }
  }
}

void BrowserManager::FinalizePendingForTab(const std::string& tab_id,
                                           const std::string& state) {
  std::vector<std::string> keys;
  for (const auto& entry : pending_network_) {
    if (entry.second.tab_id == tab_id) keys.push_back(entry.first);
  }
  for (const std::string& key : keys) {
    FinalizePendingNetwork(key, state);
  }
  for (auto action_it = cdp_actions_.begin(); action_it != cdp_actions_.end();) {
    if (action_it->second.tab_id == tab_id) {
      action_it = cdp_actions_.erase(action_it);
    } else {
      ++action_it;
    }
  }
}

void BrowserManager::FinalizeAllPendingNetworks(const std::string& state) {
  std::vector<std::string> keys;
  keys.reserve(pending_network_.size());
  for (const auto& entry : pending_network_) keys.push_back(entry.first);
  for (const std::string& key : keys) {
    FinalizePendingNetwork(key, state);
  }
  cdp_actions_.clear();
}

void BrowserManager::HandleNetworkResponseBody(CdpAction* action, bool success,
                                               CefRefPtr<CefDictionaryValue> result) {
  if (!action) return;
  PendingNetwork* pending = FindPending(action->network_key);
  if (!pending) return;
  if (!success) {
    const std::string message = ErrorMessageFromResult(result);
    if (!message.empty()) {
      pending->record->SetString("bodyError", ToCefString(message));
    } else {
      pending->record->SetString("bodyError", ToCefString("读取响应正文失败"));
    }
    return;
  }
  if (!result) {
    pending->record->SetString("bodyError", ToCefString("响应正文为空"));
    return;
  }
  const bool base64 = DictBool(result, "base64Encoded");
  const std::string raw_body = DictString(result, "body");
  std::string bytes;
  if (base64) {
    CefRefPtr<CefBinaryValue> binary =
        CefBase64Decode(ToCefString(raw_body));
    if (!binary) {
      pending->record->SetString("bodyError", ToCefString("响应正文解码失败"));
      return;
    }
    bytes.resize(binary->GetSize());
    if (!bytes.empty()) {
      binary->GetData(&bytes[0], bytes.size(), 0);
    }
  } else {
    bytes = raw_body;
  }

  if (bytes.size() > static_cast<size_t>(INT_MAX)) {
    pending->record->SetDouble("bodySize", static_cast<double>(bytes.size()));
  } else {
    pending->record->SetInt("bodySize", static_cast<int>(bytes.size()));
  }
  pending->record->SetBool("bodyBase64", base64);

  const std::string mime = DictString(pending->record, "mimeType");
  if (bytes.size() <= kMaxSavedBodyBytes) {
    const std::string extension = ExtensionForBody(
        mime, DictString(pending->record, "url"), base64);
    const std::string body_id = DictString(pending->record, "id");
    const std::string saved = logger_.SaveBody(body_id, extension, bytes);
    if (!saved.empty()) {
      pending->record->SetString("bodyFile", ToCefString(saved));
    }
  } else {
    pending->record->SetString(
        "bodyError", ToCefString("正文超过保存上限（16777216 字节）"));
  }

  const bool textual = !base64 || IsTextualMime(mime);
  if (textual) {
    std::string preview = Utf8Prefix(bytes, kMaxBodyPreviewChars);
    const bool truncated = preview.size() < bytes.size();
    pending->record->SetString("bodyPreview", ToCefString(preview));
    pending->record->SetBool("bodyPreviewTruncated", truncated);
  }
}

void BrowserManager::OnPageDevToolsMethodResult(const std::string& tab_id,
                                                int message_id, bool success,
                                                const void* result,
                                                size_t result_size) {
  auto action_it = cdp_actions_.find(message_id);
  if (action_it == cdp_actions_.end()) return;
  CdpAction action = std::move(action_it->second);
  cdp_actions_.erase(action_it);
  if (!action.tab_id.empty() && action.tab_id != tab_id) return;

  CefRefPtr<CefDictionaryValue> result_dict = nullptr;
  if (result && result_size > 0) {
    CefRefPtr<CefValue> value =
        CefParseJSON(result, result_size, JSON_PARSER_RFC);
    if (value && value->GetType() == VTYPE_DICTIONARY) {
      result_dict = value->GetDictionary();
    }
  }

  if (action.type == CdpAction::Type::Screenshot) {
    if (!success || !result_dict) return;
    const std::string encoded = DictString(result_dict, "data");
    if (encoded.empty()) return;
    CefRefPtr<CefBinaryValue> binary =
        CefBase64Decode(ToCefString(encoded));
    if (!binary) return;
    std::string bytes(binary->GetSize(), '\0');
    if (!bytes.empty()) {
      binary->GetData(&bytes[0], bytes.size(), 0);
    }
    if (bytes.empty()) return;

    int width = 0;
    int height = 0;
    ReadPngSize(bytes, &width, &height);
    const std::string file = logger_.SaveScreenshot(
        action.screenshot_kind, action.screenshot_source_event_id, bytes);
    if (file.empty()) return;

    CefRefPtr<CefDictionaryValue> data = MakeDictionary();
    data->SetString("kind", ToCefString(action.screenshot_kind.empty()
                                             ? "page"
                                             : action.screenshot_kind));
    data->SetString("eventId",
                    ToCefString(action.screenshot_source_event_id));
    data->SetString("file", ToCefString(file));
    data->SetInt("width", width);
    data->SetInt("height", height);
    SetNumber(data, "bytes", static_cast<double>(bytes.size()));
    logger_.RecordEvent("screenshot", action.tab_id,
                        action.screenshot_page_url,
                        action.screenshot_page_title, data);
    return;
  }

  if (action.type == CdpAction::Type::GetRequestPostData) {
    PendingNetwork* pending = FindPending(action.network_key);
    if (!pending) return;
    if (success && result_dict) {
      const std::string post_data = DictString(result_dict, "postData");
      pending->record->SetString("postData", ToCefString(post_data));
    }
    pending->post_data_done = true;
    ContinueNetworkFinish(action.network_key);
    return;
  }

  if (action.type == CdpAction::Type::GetResponseBody) {
    PendingNetwork* pending = FindPending(action.network_key);
    if (!pending) return;
    HandleNetworkResponseBody(&action, success, result_dict);
    FinalizePendingNetwork(action.network_key,
                           pending->failed ? "failed" : "complete");
  }
}

}  // namespace simbrowser
