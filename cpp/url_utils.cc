#include "url_utils.h"

#include <algorithm>
#include <cctype>
#include <regex>
#include <set>
#include <string>

#include "include/cef_parser.h"
#include "util.h"

namespace simbrowser {

namespace {

std::string Trim(const std::string& value) {
  size_t begin = 0;
  size_t end = value.size();
  while (begin < end && std::isspace(static_cast<unsigned char>(value[begin]))) {
    ++begin;
  }
  while (end > begin &&
         std::isspace(static_cast<unsigned char>(value[end - 1]))) {
    --end;
  }
  return value.substr(begin, end - begin);
}

std::string LowerAscii(std::string value) {
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char ch) {
    return static_cast<char>(std::tolower(ch));
  });
  return value;
}

bool ContainsWhitespace(const std::string& value) {
  return std::any_of(value.begin(), value.end(), [](unsigned char ch) {
    return std::isspace(ch) != 0;
  });
}

std::string NormalizeUrl(const std::string& input) {
  CefURLParts parts;
  if (!CefParseURL(ToCefString(input), parts)) return std::string();
  CefString normalized;
  if (!CefCreateURL(parts, normalized)) return std::string();
  return normalized.ToString();
}

bool IsLocalHost(const std::string& input) {
  static const std::regex kLocalhost("^localhost(:\\d+)?(?:/|\\?|#|$)",
                                     std::regex::icase);
  static const std::regex kLoopback(
      "^127\\.0\\.0\\.1(:\\d+)?(?:/|\\?|#|$)", std::regex::icase);
  static const std::regex kIpv6Local("^\\[::1\\](:\\d+)?(?:/|\\?|#|$)",
                                     std::regex::icase);
  static const std::regex kIpv4(
      "^\\d{1,3}(?:\\.\\d{1,3}){3}(:\\d+)?(?:/|\\?|#|$)", std::regex::icase);
  return std::regex_search(input, kLocalhost) ||
         std::regex_search(input, kLoopback) ||
         std::regex_search(input, kIpv6Local) ||
         std::regex_search(input, kIpv4);
}

bool IsAllowedScheme(const std::string& scheme, bool popup) {
  static const std::set<std::string> kAddressSchemes = {"http", "https", "file",
                                                       "about"};
  static const std::set<std::string> kPopupSchemes = {"http", "https", "file",
                                                     "about", "blob"};
  return (popup ? kPopupSchemes : kAddressSchemes).count(scheme) != 0;
}

bool IsAllowedUrlInternal(const std::string& url, bool popup) {
  CefURLParts parts;
  if (!CefParseURL(ToCefString(url), parts)) return false;
  const std::string scheme = LowerAscii(FromCefStringStruct(parts.scheme));
  if (!IsAllowedScheme(scheme, popup)) return false;
  if (scheme == "about") {
    return LowerAscii(FromCefStringStruct(parts.spec)) == "about:blank";
  }
  return true;
}

}  // namespace

AddressResult ResolveAddress(const std::string& raw_input) {
  AddressResult result;
  const std::string input = Trim(raw_input);
  if (input.empty()) {
    result.error = "请输入网址或搜索内容";
    return result;
  }

  static const std::regex kScheme("^([a-zA-Z][a-zA-Z0-9+.-]*):");
  static const std::regex kPort("^([a-zA-Z0-9.-]+):(\\d+)(?:[/?#]|$)");
  static const std::set<std::string> kKnownSchemes = {
      "http", "https", "file", "about", "data", "javascript", "vbscript",
      "chrome", "chrome-extension", "edge", "mailto", "tel", "ftp", "ws",
      "wss", "blob"};
  std::smatch scheme_match;
  std::smatch port_match;
  const bool has_scheme =
      std::regex_search(input, scheme_match, kScheme);
  const bool has_port = std::regex_search(input, port_match, kPort);
  const bool looks_like_host_and_port =
      has_port && port_match[1].matched && !ContainsWhitespace(port_match[1]) &&
      kKnownSchemes.count(LowerAscii(port_match[1])) == 0;

  if (has_scheme && !looks_like_host_and_port) {
    const std::string scheme = LowerAscii(scheme_match[1]);
    if (!IsAllowedScheme(scheme, false)) {
      result.error = "不支持的协议：" + scheme + ":";
      return result;
    }
    if (scheme == "about") {
      if (LowerAscii(input) != "about:blank") {
        result.error = "仅支持 about:blank";
        return result;
      }
      result.ok = true;
      result.kind = "url";
      result.url = "about:blank";
      return result;
    }
    CefURLParts parts;
    if (!CefParseURL(ToCefString(input), parts)) {
      result.error = "网址格式不正确";
      return result;
    }
    result.url = NormalizeUrl(input);
    if (result.url.empty()) {
      result.error = "网址格式不正确";
      return result;
    }
    result.ok = true;
    result.kind = "url";
    return result;
  }

  if (!ContainsWhitespace(input)) {
    const bool local = IsLocalHost(input);
    const std::string candidate =
        (local ? "http://" : "https://") + input;
    CefURLParts parts;
    if (CefParseURL(ToCefString(candidate), parts)) {
      const std::string host = FromCefStringStruct(parts.host);
      if (local || host.find('.') != std::string::npos ||
          host == "localhost") {
        const std::string normalized = NormalizeUrl(candidate);
        if (!normalized.empty()) {
          result.ok = true;
          result.kind = "url";
          result.url = normalized;
          return result;
        }
      }
    }
  }

  result.ok = true;
  result.kind = "search";
  result.url = "https://www.bing.com/search?q=" +
               CefURIEncode(ToCefString(input), true).ToString();
  return result;
}

bool IsAllowedAddressUrl(const std::string& url) {
  return IsAllowedUrlInternal(url, false);
}

bool IsAllowedPopupUrl(const std::string& url) {
  return IsAllowedUrlInternal(url, true);
}

}  // namespace simbrowser
