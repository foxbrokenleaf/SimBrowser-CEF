#include "network_markdown.h"

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <set>
#include <string>
#include <vector>

#include "include/cef_parser.h"
#include "util.h"

namespace simbrowser {

namespace {

constexpr size_t kTableUrlLimit = 180;
constexpr size_t kTitlePathLimit = 96;
constexpr size_t kRequestBodyPreviewLimit = 32000;

std::string EscapeMarkdownText(const std::string& value) {
  static const std::string kSpecial = "\\`*_[]|<>~";
  std::string text;
  for (char ch : value) {
    if (ch == '\r' || ch == '\n') {
      text.push_back(' ');
    } else {
      text.push_back(ch);
    }
  }
  std::string result;
  for (char ch : text) {
    if (kSpecial.find(ch) != std::string::npos) result.push_back('\\');
    result.push_back(ch);
  }
  return result;
}

std::string InlineCode(const std::string& value) {
  std::string text;
  for (char ch : value) {
    text.push_back((ch == '\r' || ch == '\n') ? ' ' : ch);
  }
  int longest = 0;
  int current = 0;
  for (char ch : text) {
    if (ch == '`') {
      ++current;
      longest = std::max(longest, current);
    } else {
      current = 0;
    }
  }
  const std::string delimiter(static_cast<size_t>(longest + 1), '`');
  const bool pad = !text.empty() && (text.front() == '`' || text.back() == '`');
  return delimiter + (pad ? " " : "") + text + (pad ? " " : "") + delimiter;
}

std::string FenceFor(const std::string& text) {
  int longest = 0;
  int current = 0;
  for (char ch : text) {
    if (ch == '`') {
      ++current;
      longest = std::max(longest, current);
    } else {
      current = 0;
    }
  }
  return std::string(static_cast<size_t>(std::max(3, longest + 1)), '`');
}

std::string CodeBlock(const std::string& text, const std::string& language = "") {
  std::string content;
  for (char ch : text) {
    if (ch != '\r') content.push_back(ch);
  }
  while (!content.empty() && content.back() == '\n') content.pop_back();
  const std::string fence = FenceFor(content);
  return fence + language + "\n" + content + "\n" + fence;
}

std::string TruncateUtf8(const std::string& text, size_t max_chars) {
  size_t count = 0;
  size_t index = 0;
  while (index < text.size()) {
    const unsigned char lead = static_cast<unsigned char>(text[index]);
    size_t width = 1;
    if ((lead & 0x80) == 0) {
      width = 1;
    } else if ((lead & 0xE0) == 0xC0) {
      width = 2;
    } else if ((lead & 0xF0) == 0xE0) {
      width = 3;
    } else if ((lead & 0xF8) == 0xF0) {
      width = 4;
    }
    if (index + width > text.size()) width = 1;
    if (count == max_chars) {
      return text.substr(0, index) + "…";
    }
    index += width;
    ++count;
  }
  return text;
}

std::string GetString(CefRefPtr<CefDictionaryValue> dictionary,
                      const char* key) {
  if (!dictionary || !dictionary->HasKey(key)) return std::string();
  if (dictionary->GetType(key) != VTYPE_STRING) return std::string();
  return dictionary->GetString(key).ToString();
}

bool HasNonNull(CefRefPtr<CefDictionaryValue> dictionary, const char* key) {
  if (!dictionary || !dictionary->HasKey(key)) return false;
  return dictionary->GetType(key) != VTYPE_NULL;
}

double NumberOr(CefRefPtr<CefDictionaryValue> dictionary,
                const char* key,
                double fallback) {
  if (!dictionary || !dictionary->HasKey(key)) return fallback;
  const CefValueType type = dictionary->GetType(key);
  if (type == VTYPE_INT) return static_cast<double>(dictionary->GetInt(key));
  if (type == VTYPE_DOUBLE) return dictionary->GetDouble(key);
  return fallback;
}

std::string HeaderValueToString(CefRefPtr<CefDictionaryValue> headers,
                                const CefString& key) {
  if (!headers) return std::string();
  const CefValueType type = headers->GetType(key);
  if (type == VTYPE_STRING) return headers->GetString(key).ToString();
  if (type == VTYPE_LIST) {
    CefRefPtr<CefListValue> list = headers->GetList(key);
    std::string result;
    if (!list) return result;
    for (size_t i = 0; i < list->GetSize(); ++i) {
      if (i) result += ", ";
      if (list->GetType(i) == VTYPE_STRING) {
        result += list->GetString(i).ToString();
      } else if (list->GetType(i) == VTYPE_INT) {
        result += std::to_string(list->GetInt(i));
      }
    }
    return result;
  }
  if (type == VTYPE_INT) return std::to_string(headers->GetInt(key));
  if (type == VTYPE_DOUBLE) {
    char buffer[32] = {};
    std::snprintf(buffer, sizeof(buffer), "%.6g", headers->GetDouble(key));
    return buffer;
  }
  if (type == VTYPE_BOOL) return headers->GetBool(key) ? "true" : "false";
  return std::string();
}

std::string HeaderLines(CefRefPtr<CefDictionaryValue> headers) {
  if (!headers) return std::string();
  CefDictionaryValue::KeyList keys;
  if (!headers->GetKeys(keys)) return std::string();
  std::sort(keys.begin(), keys.end(), [](const CefString& left,
                                         const CefString& right) {
    return left.ToString() < right.ToString();
  });
  std::string result;
  for (const CefString& key : keys) {
    const std::string name = key.ToString();
    const std::string raw = HeaderValueToString(headers, key);
    std::string value;
    for (char ch : raw) {
      if (ch != '\r') value.push_back(ch);
    }
    std::vector<std::string> lines;
    size_t start = 0;
    while (start <= value.size()) {
      const size_t newline = value.find('\n', start);
      if (newline == std::string::npos) {
        lines.push_back(value.substr(start));
        break;
      }
      lines.push_back(value.substr(start, newline - start));
      start = newline + 1;
    }
    if (!result.empty()) result.push_back('\n');
    result += name + ": " + (lines.empty() ? std::string() : lines[0]);
    for (size_t i = 1; i < lines.size(); ++i) {
      if (!lines[i].empty()) result += "\n  " + lines[i];
    }
  }
  return result;
}

std::string LanguageForMime(const std::string& mime) {
  const std::string value = BaseMime(mime);
  if (value.find("json") != std::string::npos) return "json";
  if (value.find("html") != std::string::npos) return "html";
  if (value.find("xml") != std::string::npos) return "xml";
  if (value.find("javascript") != std::string::npos) return "javascript";
  if (value.find("css") != std::string::npos) return "css";
  if (value.find("yaml") != std::string::npos) return "yaml";
  if (value.find("csv") != std::string::npos) return "csv";
  return std::string();
}

std::string PathForUrl(const std::string& url) {
  CefURLParts parts;
  if (!CefParseURL(ToCefString(url), parts)) return url;
  std::string path = FromCefStringStruct(parts.path);
  if (path.empty()) path = "/";
  const std::string query = FromCefStringStruct(parts.query);
  if (!query.empty()) path += "?" + query;
  return path;
}

std::string DisplayPath(const std::string& url) {
  return TruncateUtf8(PathForUrl(url), kTitlePathLimit);
}

std::string StateLabel(CefRefPtr<CefDictionaryValue> record) {
  const std::string state = GetString(record, "state");
  if (state == "failed") return "失败";
  if (state == "incomplete") return "未完成";
  return "ok";
}

std::string StatusText(CefRefPtr<CefDictionaryValue> record) {
  const std::string state = GetString(record, "state");
  if (state == "failed") return "失败";
  if (state == "incomplete") return "未完成";
  const double status = NumberOr(record, "status", 0);
  if (status > 0) {
    std::string label = std::to_string(static_cast<int>(status));
    const std::string text = GetString(record, "statusText");
    if (!text.empty()) label += " " + EscapeMarkdownText(text);
    return label;
  }
  return "—";
}

std::string FailureText(CefRefPtr<CefDictionaryValue> record) {
  if (!record || !record->HasKey("failure")) return std::string();
  if (record->GetType("failure") != VTYPE_DICTIONARY) return std::string();
  CefRefPtr<CefDictionaryValue> failure = record->GetDictionary("failure");
  if (!failure) return std::string();
  std::string result = GetString(failure, "errorText");
  if (result.empty()) result = "请求失败";
  if (failure->HasKey("canceled") && failure->GetBool("canceled")) {
    result += "；已取消";
  }
  const std::string blocked = GetString(failure, "blockedReason");
  if (!blocked.empty()) result += "；原因：" + blocked;
  return result;
}

std::string FormatInitiator(CefRefPtr<CefDictionaryValue> record) {
  std::string type = GetString(record, "initiatorType");
  const std::string url = GetString(record, "initiatorUrl");
  if (type.empty() && url.empty()) return std::string();
  if (type.empty()) return url;
  if (url.empty()) return type;
  return type + " · " + url;
}

std::string SessionStatusLabel(const std::string& status) {
  if (status == "recording") return "记录中";
  if (status == "recovered") return "已恢复（数据不完整）";
  return "已结束";
}

std::string AppLine(CefRefPtr<CefDictionaryValue> session) {
  std::vector<std::string> parts;
  CefRefPtr<CefDictionaryValue> app;
  if (session && session->HasKey("app") &&
      session->GetType("app") == VTYPE_DICTIONARY) {
    app = session->GetDictionary("app");
  }
  if (app) {
    const std::string name = GetString(app, "name");
    const std::string version = GetString(app, "version");
    if (!name.empty()) parts.push_back(name);
    if (!version.empty()) parts.push_back("v" + version);
  }
  CefRefPtr<CefDictionaryValue> runtime;
  if (session && session->HasKey("runtime") &&
      session->GetType("runtime") == VTYPE_DICTIONARY) {
    runtime = session->GetDictionary("runtime");
  }
  if (runtime) {
    const std::string chrome = GetString(runtime, "chrome");
    const std::string cef = GetString(runtime, "cef");
    const std::string electron = GetString(runtime, "electron");
    if (!chrome.empty()) parts.push_back("Chromium " + chrome);
    if (!cef.empty()) parts.push_back("CEF " + cef);
    if (!electron.empty()) parts.push_back("Electron " + electron);
  }
  std::string result;
  for (size_t i = 0; i < parts.size(); ++i) {
    if (i) result += " · ";
    result += parts[i];
  }
  return result;
}

bool ThenHasNumber(CefRefPtr<CefDictionaryValue> record, const char* key) {
  if (!record || !record->HasKey(key)) return false;
  const CefValueType type = record->GetType(key);
  return type == VTYPE_INT || type == VTYPE_DOUBLE;
}

std::string BuildSummaryTable(
    const std::vector<CefRefPtr<CefDictionaryValue>>& records) {
  std::string table =
      "| # | 时间 | 方法 | 状态 | 类型 | URL | 大小 | 耗时 |\n"
      "| ---: | --- | --- | --- | --- | --- | ---: | ---: |\n";
  for (size_t i = 0; i < records.size(); ++i) {
    CefRefPtr<CefDictionaryValue> record = records[i];
    const std::string method = GetString(record, "method");
    const std::string url = EscapeMarkdownText(
        TruncateUtf8(GetString(record, "url"), kTableUrlLimit));
    const std::string type = EscapeMarkdownText(GetString(record, "resourceType"));
    const double duration = NumberOr(record, "durationMs", 0);
    const double size = NumberOr(record, "bodySize", -1);
    const double encoded = NumberOr(record, "encodedDataLength", 0);
    const double show_size = size >= 0 ? size : encoded;
    table += "| " + std::to_string(i + 1) + " | " +
             FormatClock(GetString(record, "ts")) + " | " +
             EscapeMarkdownText(method) + " | " + StatusText(record) + " | " +
             type + " | " + url + " | " +
             FormatBytes(static_cast<int64_t>(show_size)) + " | " +
             (duration > 0 ? FormatDuration(static_cast<int64_t>(duration)) : "—") +
             " |\n";
  }
  return table;
}

std::string RenderDetail(CefRefPtr<CefDictionaryValue> record, size_t index) {
  std::string out;
  const std::string method = GetString(record, "method");
  const std::string url = GetString(record, "url");
  const std::string state = GetString(record, "state");
  out += "### " + std::to_string(index) + ". " + InlineCode(method) + " " +
         InlineCode(DisplayPath(url)) + "\n\n";
  out += "- **完整 URL**：" + InlineCode(url) + "\n";
  out += "- **请求 ID**：" + InlineCode(GetString(record, "id")) + "\n";
  out += "- **开始时间**：" + FormatLocalDateTime(GetString(record, "ts"), true) +
         "（" + GetString(record, "ts") + "）\n";
  out += "- **结束时间**：" +
         FormatLocalDateTime(GetString(record, "finishedAt"), true) + "\n";
  out += "- **耗时**：" +
         FormatDuration(static_cast<int64_t>(NumberOr(record, "durationMs", -1))) +
         "\n";
  std::string status = StatusText(record);
  if (!state.empty()) status += "（状态标记：" + InlineCode(state) + "）";
  out += "- **状态**：" + status + "\n";
  out += "- **资源类型**：" +
         EscapeMarkdownText(GetString(record, "resourceType").empty()
                                ? std::string("Other")
                                : GetString(record, "resourceType")) +
         "\n";
  const std::string mime = GetString(record, "mimeType");
  if (!mime.empty()) out += "- **MIME**：" + InlineCode(mime) + "\n";
  const std::string protocol = GetString(record, "protocol");
  if (!protocol.empty()) out += "- **协议**：" + InlineCode(protocol) + "\n";
  const std::string remote_ip = GetString(record, "remoteIPAddress");
  if (!remote_ip.empty()) {
    const double remote_port = NumberOr(record, "remotePort", 0);
    std::string address = remote_ip;
    if (remote_port > 0) address += ":" + std::to_string(static_cast<int>(remote_port));
    out += "- **远程地址**：" + InlineCode(address) + "\n";
  }
  CefRefPtr<CefDictionaryValue> response_headers;
  if (record->HasKey("responseHeaders") &&
      record->GetType("responseHeaders") == VTYPE_DICTIONARY) {
    response_headers = record->GetDictionary("responseHeaders");
  }
  CefRefPtr<CefDictionaryValue> request_headers;
  if (record->HasKey("requestHeaders") &&
      record->GetType("requestHeaders") == VTYPE_DICTIONARY) {
    request_headers = record->GetDictionary("requestHeaders");
  }
  const std::string disk_cache =
      record->HasKey("fromDiskCache") && record->GetBool("fromDiskCache") ? "是" : "否";
  const std::string sw = record->HasKey("fromServiceWorker") &&
                                 record->GetBool("fromServiceWorker")
                             ? "是"
                             : "否";
  out += "- **磁盘缓存**：" + disk_cache + "；**Service Worker**：" + sw + "\n";
  if (ThenHasNumber(record, "encodedDataLength")) {
    out += "- **传输大小**：" +
           FormatBytes(static_cast<int64_t>(NumberOr(record, "encodedDataLength", 0))) +
           "\n";
  }
  if (ThenHasNumber(record, "bodySize")) {
    out += "- **正文大小**：" +
           FormatBytes(static_cast<int64_t>(NumberOr(record, "bodySize", 0))) + "\n";
  }
  const std::string page_url = GetString(record, "pageUrl");
  if (!page_url.empty()) out += "- **来源页面**：" + InlineCode(page_url) + "\n";
  const std::string initiator = FormatInitiator(record);
  if (!initiator.empty()) {
    out += "- **发起者**：" + EscapeMarkdownText(initiator) + "\n";
  }
  const std::string body_file = GetString(record, "bodyFile");
  if (!body_file.empty()) {
    out += "- **响应正文**：[" + EscapeMarkdownText(body_file) + "](" +
           body_file + ")";
    if (ThenHasNumber(record, "bodySize")) {
      out += "（" + FormatBytes(static_cast<int64_t>(NumberOr(record, "bodySize", 0))) + "）";
    }
    out += "\n";
  } else {
    const std::string body_error = GetString(record, "bodyError");
    if (!body_error.empty()) {
      out += "- **响应正文**：未保存（" + EscapeMarkdownText(body_error) + "）\n";
    } else if (!record->HasKey("bodyFile") || record->GetType("bodyFile") == VTYPE_NULL) {
      if (GetString(record, "bodyPreview").empty()) {
        out += "- **响应正文**：无\n";
      } else {
        out += "- **响应正文**：仅预览（完整文件未保存）\n";
      }
    }
    if (!body_error.empty() && !body_file.empty()) {
      out += "- **正文提示**：" + EscapeMarkdownText(body_error) + "\n";
    }
  }
  const std::string failure = FailureText(record);
  if (!failure.empty()) out += "- **失败信息**：" + EscapeMarkdownText(failure) + "\n";
  out += "\n#### 请求头\n\n";
  const std::string request_headers_text = HeaderLines(request_headers);
  out += (request_headers_text.empty() ? "（无）" : CodeBlock(request_headers_text, "http")) + "\n\n";
  const std::string post_data = GetString(record, "postData");
  if (!post_data.empty()) {
    out += "#### 请求体\n\n";
    std::string body = post_data;
    if (body.size() > kRequestBodyPreviewLimit) {
      body = TruncateUtf8(body, kRequestBodyPreviewLimit) +
             "\n…（Markdown 中已截断，完整内容见 network.jsonl）";
    }
    std::string content_type;
    if (request_headers) {
      CefDictionaryValue::KeyList keys;
      request_headers->GetKeys(keys);
      for (const CefString& key : keys) {
        if (key.ToString() == "content-type" ||
            key.ToString() == "Content-Type") {
          content_type = HeaderValueToString(request_headers, key);
        }
      }
    }
    out += CodeBlock(body, LanguageForMime(content_type)) + "\n\n";
  } else if (record->HasKey("hasPostData") &&
             record->GetBool("hasPostData")) {
    out += "#### 请求体\n\n（未捕获到文本请求体，可能为流式上传或二进制数据）\n\n";
  }
  out += "#### 响应头\n\n";
  const std::string response_headers_text = HeaderLines(response_headers);
  out += (response_headers_text.empty() ? "（无）" : CodeBlock(response_headers_text, "http")) + "\n\n";
  const std::string preview = GetString(record, "bodyPreview");
  if (!preview.empty()) {
    const bool truncated =
        record->HasKey("bodyPreviewTruncated") &&
        record->GetBool("bodyPreviewTruncated");
    out += truncated ? "#### 响应正文预览（已截断）\n\n"
                     : "#### 响应正文预览\n\n";
    if (!body_file.empty()) {
      out += "完整响应正文保存在 [" + EscapeMarkdownText(body_file) + "](" +
             body_file + ")。\n\n";
    } else {
      out += "完整响应正文未保存。\n\n";
    }
    out += CodeBlock(preview, LanguageForMime(GetString(record, "mimeType"))) + "\n\n";
  } else if (!body_file.empty()) {
    out += "> 响应正文为二进制或没有可显示的文本预览，完整内容见 [" +
           EscapeMarkdownText(body_file) + "](" + body_file + ")。\n\n";
  }
  while (!out.empty() && (out.back() == '\n' || out.back() == '\r')) {
    out.pop_back();
  }
  return out;
}

}  // namespace

std::string RenderNetworkMarkdown(
    CefRefPtr<CefDictionaryValue> session,
    const std::vector<CefRefPtr<CefDictionaryValue>>& records,
    const std::string& generated_at,
    const std::string& session_dir,
    bool report_exists) {
  std::vector<CefRefPtr<CefDictionaryValue>> sorted = records;
  std::sort(sorted.begin(), sorted.end(),
            [](const CefRefPtr<CefDictionaryValue>& left,
               const CefRefPtr<CefDictionaryValue>& right) {
              const std::string left_ts = GetString(left, "ts");
              const std::string right_ts = GetString(right, "ts");
              if (left_ts != right_ts) return left_ts < right_ts;
              return GetString(left, "id") < GetString(right, "id");
            });

  const std::string session_id =
      session ? GetString(session, "id") : std::string();
  const std::string status =
      session ? GetString(session, "status") : std::string("closed");
  const std::string started_at =
      session ? GetString(session, "startedAt") : std::string();
  const std::string ended_at =
      session ? GetString(session, "endedAt") : std::string();

  int failed = 0;
  int64_t response_bytes = 0;
  for (const auto& record : sorted) {
    if (GetString(record, "state") == "failed") ++failed;
    const double size = NumberOr(record, "bodySize", 0);
    if (size > 0) response_bytes += static_cast<int64_t>(size);
  }

  std::string out;
  out += "# SimBrowser 网络请求日志\n\n";
  out += "- **会话**：" + InlineCode(session_id) + "\n";
  out += "- **状态**：" + SessionStatusLabel(status) + "\n";
  out += "- **开始时间**：" + FormatLocalDateTime(started_at, false) + "\n";
  out += "- **结束时间**：" +
         (ended_at.empty() ? std::string("—") : FormatLocalDateTime(ended_at, false)) +
         "\n";
  if (session && session->HasKey("recovery") &&
      session->GetType("recovery") == VTYPE_DICTIONARY) {
    CefRefPtr<CefDictionaryValue> recovery = session->GetDictionary("recovery");
    const std::string through = GetString(recovery, "dataThrough");
    if (!through.empty()) {
      out += "- **数据截至**：" + FormatLocalDateTime(through, false) + "\n";
    }
  }
  const std::string app_line = AppLine(session);
  if (!app_line.empty()) out += "- **应用**：" + EscapeMarkdownText(app_line) + "\n";
  out += "- **请求总数**：" + std::to_string(sorted.size()) + "（失败 " +
         std::to_string(failed) + "）\n";
  out += "- **响应正文总量**：" + FormatBytes(response_bytes) + "\n";
  out += "- **生成时间**：" + FormatLocalDateTime(generated_at, true) + "\n";
  const bool has_report =
      report_exists || status == "closed" || status == "recovered";
  out += std::string("- **原始日志**：[network.jsonl](network.jsonl) · "
                     "[events.jsonl](events.jsonl)") +
         (has_report ? " · [report.html](report.html)" : "") + "\n";
  out += "\n> 时间均按本机时区（" + LocalTimeZoneLabel() +
         "）显示。完整机器可读字段以 `network.jsonl` 为准；响应正文保存在 `bodies/`。\n";
  out += ">\n> ⚠️ 请求头、请求体和响应正文可能包含 Cookie、Token、密码等敏感信息，请妥善保管本文件。\n";
  if (status == "recording") {
    out += ">\n> 会话仍在记录中，本文件会随网络请求更新；关闭浏览器后生成最终版本。\n";
  }
  if (session && session->HasKey("recovery") &&
      session->GetType("recovery") == VTYPE_DICTIONARY) {
    CefRefPtr<CefDictionaryValue> recovery = session->GetDictionary("recovery");
    const std::string note = GetString(recovery, "note");
    if (!note.empty()) {
      out += ">\n> ♻️ **恢复说明**：" + EscapeMarkdownText(note) + "\n";
    }
  }
  out += "\n## 请求概览\n\n";
  if (sorted.empty()) {
    out += "> 本次会话尚未记录到网络请求。\n\n";
  } else {
    out += BuildSummaryTable(sorted) + "\n";
    out += "## 请求明细\n\n";
    for (size_t i = 0; i < sorted.size(); ++i) {
      out += RenderDetail(sorted[i], i + 1);
      out += "\n\n";
    }
  }
  out += "---\n\n*由 SimBrowser 自动生成 · " +
         FormatLocalDateTime(generated_at, true) + "*\n";
  return out;
}

}  // namespace simbrowser
