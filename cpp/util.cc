#include "util.h"

#include <windows.h>
#include <winternl.h>

#include <algorithm>
#include <cctype>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <filesystem>
#include <fstream>
#include <map>
#include <system_error>
#include <vector>

#include "include/cef_parser.h"

namespace simbrowser {

namespace {

std::wstring MmTimePath(const std::string& path) {
  return Utf8ToWide(path);
}

bool ParseIsoToLocalTm(const std::string& iso, std::tm* local_tm, int* millis) {
  if (iso.size() < 19) return false;
  int year = 0;
  int month = 0;
  int day = 0;
  int hour = 0;
  int minute = 0;
  int second = 0;
  if (std::sscanf(iso.c_str(), "%4d-%2d-%2dT%2d:%2d:%2d", &year, &month, &day,
                  &hour, &minute, &second) != 6) {
    return false;
  }
  int ms = 0;
  if (iso.size() > 19 && iso[19] == '.') {
    size_t index = 20;
    int digits = 0;
    while (index < iso.size() && digits < 3 &&
           std::isdigit(static_cast<unsigned char>(iso[index]))) {
      ms = ms * 10 + (iso[index] - '0');
      ++index;
      ++digits;
    }
    while (digits < 3) {
      ms *= 10;
      ++digits;
    }
  }

  std::tm utc = {};
  utc.tm_year = year - 1900;
  utc.tm_mon = month - 1;
  utc.tm_mday = day;
  utc.tm_hour = hour;
  utc.tm_min = minute;
  utc.tm_sec = second;
  utc.tm_isdst = 0;
  const __time64_t seconds = _mkgmtime64(&utc);
  if (seconds == -1) return false;
  if (localtime_s(local_tm, &seconds) != 0) return false;
  if (millis) *millis = ms;
  return true;
}

std::string CefStringToUtf8(const CefString& value) {
  return value.ToString();
}

}  // namespace

std::string WideToUtf8(const std::wstring& text) {
  if (text.empty()) return std::string();
  const int size = WideCharToMultiByte(CP_UTF8, 0, text.data(),
                                       static_cast<int>(text.size()), nullptr, 0,
                                       nullptr, nullptr);
  if (size <= 0) return std::string();
  std::string result(static_cast<size_t>(size), '\0');
  WideCharToMultiByte(CP_UTF8, 0, text.data(), static_cast<int>(text.size()),
                      result.data(), size, nullptr, nullptr);
  return result;
}

std::wstring Utf8ToWide(const std::string& text) {
  if (text.empty()) return std::wstring();
  const int size = MultiByteToWideChar(CP_UTF8, 0, text.data(),
                                       static_cast<int>(text.size()), nullptr, 0);
  if (size <= 0) return std::wstring();
  std::wstring result(static_cast<size_t>(size), L'\0');
  MultiByteToWideChar(CP_UTF8, 0, text.data(), static_cast<int>(text.size()),
                      result.data(), size);
  return result;
}

std::wstring ExeDirectoryWide() {
  std::vector<wchar_t> buffer(MAX_PATH);
  for (;;) {
    const DWORD size =
        GetModuleFileNameW(nullptr, buffer.data(), static_cast<DWORD>(buffer.size()));
    if (size == 0) return std::wstring();
    if (size < buffer.size() - 1) {
      std::wstring path(buffer.data(), size);
      const size_t slash = path.find_last_of(L"\\/");
      return slash == std::wstring::npos ? std::wstring()
                                         : path.substr(0, slash + 1);
    }
    buffer.resize(buffer.size() * 2);
  }
}

std::string ExeDirectoryUtf8() { return WideToUtf8(ExeDirectoryWide()); }

std::string JoinPath(const std::string& left, const std::string& right) {
  if (left.empty()) return right;
  if (right.empty()) return left;
  const char last = left.back();
  if (last == '\\' || last == '/') return left + right;
  return left + "\\" + right;
}

std::string GetEnvUtf8(const char* name) {
  const DWORD required = GetEnvironmentVariableW(Utf8ToWide(name).c_str(), nullptr, 0);
  if (required == 0) return std::string();
  std::wstring value(required, L'\0');
  const DWORD written = GetEnvironmentVariableW(
      Utf8ToWide(name).c_str(), value.data(), required);
  if (written == 0) return std::string();
  value.resize(written);
  return WideToUtf8(value);
}

std::string LocalAppDataDirectory() {
  const std::string local_app_data = GetEnvUtf8("LOCALAPPDATA");
  if (!local_app_data.empty()) {
    return JoinPath(local_app_data, "SimBrowser");
  }
  return JoinPath(ExeDirectoryUtf8(), "sim-browser-data");
}

std::string WindowsVersionString() {
  using RtlGetVersionFn = LONG(WINAPI*)(PRTL_OSVERSIONINFOW);
  RTL_OSVERSIONINFOW info = {};
  info.dwOSVersionInfoSize = sizeof(info);
  HMODULE ntdll = GetModuleHandleW(L"ntdll.dll");
  if (ntdll) {
    const auto rtl_get_version = reinterpret_cast<RtlGetVersionFn>(
        GetProcAddress(ntdll, "RtlGetVersion"));
    if (rtl_get_version) rtl_get_version(&info);
  }
  if (info.dwMajorVersion == 0) {
    return "Windows";
  }
  const char* name = info.dwBuildNumber >= 22000 ? "Windows 11" : "Windows 10";
  char buffer[64] = {};
  std::snprintf(buffer, sizeof(buffer), "%s %lu.%lu.%lu", name,
                static_cast<unsigned long>(info.dwMajorVersion),
                static_cast<unsigned long>(info.dwMinorVersion),
                static_cast<unsigned long>(info.dwBuildNumber));
  return buffer;
}

bool EnsureDirectory(const std::string& path) {
  if (path.empty()) return false;
  std::error_code error;
  const std::filesystem::path fs_path(MmTimePath(path));
  if (std::filesystem::is_directory(fs_path, error)) return true;
  std::filesystem::create_directories(fs_path, error);
  return !error && std::filesystem::is_directory(fs_path, error);
}

bool FileExists(const std::string& path) {
  std::error_code error;
  return std::filesystem::exists(std::filesystem::path(MmTimePath(path)), error);
}

bool ReadTextFile(const std::string& path, std::string* contents) {
  if (!contents) return false;
  std::ifstream input(std::filesystem::path(MmTimePath(path)),
                      std::ios::binary);
  if (!input) return false;
  input.seekg(0, std::ios::end);
  const std::streamoff length = input.tellg();
  input.seekg(0, std::ios::beg);
  if (length < 0) return false;
  contents->resize(static_cast<size_t>(length));
  if (length > 0) {
    input.read(contents->data(), static_cast<std::streamsize>(length));
  }
  return input.good() || input.eof();
}

bool WriteTextFile(const std::string& path, const std::string& contents) {
  std::ofstream output(std::filesystem::path(MmTimePath(path)),
                       std::ios::binary | std::ios::trunc);
  if (!output) return false;
  output.write(contents.data(), static_cast<std::streamsize>(contents.size()));
  return output.good();
}

bool AppendTextFile(const std::string& path, const std::string& contents) {
  std::ofstream output(std::filesystem::path(MmTimePath(path)),
                       std::ios::binary | std::ios::app);
  if (!output) return false;
  output.write(contents.data(), static_cast<std::streamsize>(contents.size()));
  return output.good();
}

int64_t NowUnixMs() {
  return std::chrono::duration_cast<std::chrono::milliseconds>(
             std::chrono::system_clock::now().time_since_epoch())
      .count();
}

std::string IsoFromUnixMs(int64_t unix_ms) {
  const __time64_t seconds = static_cast<__time64_t>(unix_ms / 1000);
  int millis = static_cast<int>(unix_ms % 1000);
  if (millis < 0) {
    millis += 1000;
  }
  std::tm utc = {};
  if (gmtime_s(&utc, &seconds) != 0) return std::string();
  char buffer[64] = {};
  std::snprintf(buffer, sizeof(buffer), "%04d-%02d-%02dT%02d:%02d:%02d.%03dZ",
                utc.tm_year + 1900, utc.tm_mon + 1, utc.tm_mday, utc.tm_hour,
                utc.tm_min, utc.tm_sec, millis);
  return buffer;
}

std::string IsoUtcNow() { return IsoFromUnixMs(NowUnixMs()); }

std::string SessionStampLocal() {
  const int64_t now = NowUnixMs();
  const __time64_t seconds = static_cast<__time64_t>(now / 1000);
  std::tm local = {};
  if (localtime_s(&local, &seconds) != 0) return std::string();
  char buffer[32] = {};
  std::snprintf(buffer, sizeof(buffer), "%04d%02d%02d-%02d%02d%02d",
                local.tm_year + 1900, local.tm_mon + 1, local.tm_mday,
                local.tm_hour, local.tm_min, local.tm_sec);
  return buffer;
}

std::string FormatLocalDateTime(const std::string& iso, bool with_ms) {
  std::tm local = {};
  int millis = 0;
  if (!ParseIsoToLocalTm(iso, &local, &millis)) return "—";
  char buffer[64] = {};
  if (with_ms) {
    std::snprintf(buffer, sizeof(buffer), "%04d-%02d-%02d %02d:%02d:%02d.%03d",
                  local.tm_year + 1900, local.tm_mon + 1, local.tm_mday,
                  local.tm_hour, local.tm_min, local.tm_sec, millis);
  } else {
    std::snprintf(buffer, sizeof(buffer), "%04d-%02d-%02d %02d:%02d:%02d",
                  local.tm_year + 1900, local.tm_mon + 1, local.tm_mday,
                  local.tm_hour, local.tm_min, local.tm_sec);
  }
  return buffer;
}

std::string FormatClock(const std::string& iso) {
  std::tm local = {};
  int millis = 0;
  if (!ParseIsoToLocalTm(iso, &local, &millis)) return "--:--:--.---";
  char buffer[32] = {};
  std::snprintf(buffer, sizeof(buffer), "%02d:%02d:%02d.%03d", local.tm_hour,
                local.tm_min, local.tm_sec, millis);
  return buffer;
}

std::string FormatDuration(int64_t ms) {
  if (ms < 0) return "—";
  if (ms < 1000) return std::to_string(ms) + " ms";
  if (ms < 60000) {
    const double seconds = static_cast<double>(ms) / 1000.0;
    char buffer[32] = {};
    std::snprintf(buffer, sizeof(buffer), ms < 10000 ? "%.2f s" : "%.1f s",
                  seconds);
    return buffer;
  }
  const long long minutes = ms / 60000;
  const long long seconds = (ms % 60000 + 500) / 1000;
  return std::to_string(minutes) + " 分 " + std::to_string(seconds) + " 秒";
}

std::string FormatBytes(int64_t bytes) {
  if (bytes <= 0) return "0 B";
  if (bytes < 1024) return std::to_string(bytes) + " B";
  if (bytes < 1024 * 1024) {
    char buffer[32] = {};
    std::snprintf(buffer, sizeof(buffer), "%.1f KB",
                  static_cast<double>(bytes) / 1024.0);
    return buffer;
  }
  if (bytes < 1024LL * 1024 * 1024) {
    char buffer[32] = {};
    std::snprintf(buffer, sizeof(buffer), "%.1f MB",
                  static_cast<double>(bytes) / (1024.0 * 1024.0));
    return buffer;
  }
  char buffer[32] = {};
  std::snprintf(buffer, sizeof(buffer), "%.2f GB",
                static_cast<double>(bytes) / (1024.0 * 1024.0 * 1024.0));
  return buffer;
}

std::string LocalTimeZoneLabel() {
  const __time64_t now = static_cast<__time64_t>(std::time(nullptr));
  std::tm local = {};
  std::tm utc = {};
  if (localtime_s(&local, &now) != 0 || gmtime_s(&utc, &now) != 0) {
    return "UTC";
  }
  const __time64_t local_seconds = _mkgmtime64(&local);
  const __time64_t utc_seconds = _mkgmtime64(&utc);
  const int offset_minutes = static_cast<int>((local_seconds - utc_seconds) / 60);
  const char sign = offset_minutes >= 0 ? '+' : '-';
  const int absolute = std::abs(offset_minutes);
  char buffer[32] = {};
  std::snprintf(buffer, sizeof(buffer), "UTC%c%02d:%02d", sign, absolute / 60,
                absolute % 60);
  return buffer;
}

std::string Utf8Prefix(const std::string& text, size_t max_chars) {
  size_t index = 0;
  size_t count = 0;
  while (index < text.size() && count < max_chars) {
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
    index += width;
    ++count;
  }
  return text.substr(0, index);
}

std::string BaseMime(const std::string& mime) {
  const size_t end = mime.find(';');
  std::string value = mime.substr(0, end);
  while (!value.empty() && std::isspace(static_cast<unsigned char>(value.front()))) {
    value.erase(value.begin());
  }
  while (!value.empty() && std::isspace(static_cast<unsigned char>(value.back()))) {
    value.pop_back();
  }
  std::transform(value.begin(), value.end(), value.begin(), [](unsigned char ch) {
    return static_cast<char>(std::tolower(ch));
  });
  return value;
}

bool IsTextualMime(const std::string& mime) {
  const std::string value = BaseMime(mime);
  return value.rfind("text/", 0) == 0 || value == "application/json" ||
         (value.size() >= 5 && value.compare(value.size() - 5, 5, "+json") == 0) ||
         value == "application/xml" ||
         (value.size() >= 4 && value.compare(value.size() - 4, 4, "+xml") == 0) ||
         value == "application/javascript" ||
         value == "application/x-javascript" ||
         value == "application/ecmascript" ||
         value == "application/x-www-form-urlencoded" ||
         value == "image/svg+xml";
}

std::string ExtensionForBody(const std::string& mime,
                             const std::string& url,
                             bool base64_encoded) {
  static const std::map<std::string, std::string> kMimeExtensions = {
      {"text/html", "html"},
      {"application/xhtml+xml", "html"},
      {"text/css", "css"},
      {"text/javascript", "js"},
      {"application/javascript", "js"},
      {"application/x-javascript", "js"},
      {"application/ecmascript", "js"},
      {"application/json", "json"},
      {"application/ld+json", "json"},
      {"text/json", "json"},
      {"application/problem+json", "json"},
      {"text/xml", "xml"},
      {"application/xml", "xml"},
      {"image/svg+xml", "svg"},
      {"text/plain", "txt"},
      {"text/csv", "csv"},
      {"text/event-stream", "txt"},
      {"image/png", "png"},
      {"image/jpeg", "jpg"},
      {"image/gif", "gif"},
      {"image/webp", "webp"},
      {"image/avif", "avif"},
      {"image/x-icon", "ico"},
      {"image/vnd.microsoft.icon", "ico"},
      {"image/bmp", "bmp"},
      {"font/woff", "woff"},
      {"font/woff2", "woff2"},
      {"font/ttf", "ttf"},
      {"font/otf", "otf"},
      {"application/pdf", "pdf"},
      {"application/wasm", "wasm"},
      {"video/mp4", "mp4"},
      {"video/webm", "webm"},
      {"audio/mpeg", "mp3"},
      {"audio/ogg", "ogg"},
      {"audio/wav", "wav"},
      {"application/zip", "zip"},
      {"application/gzip", "gz"},
      {"application/octet-stream", "bin"},
  };
  static const std::vector<std::string> kUrlExtensions = {
      "html", "htm", "css",  "js",   "mjs",  "json", "xml",  "svg",  "txt",
      "csv",  "png", "jpg",  "jpeg", "gif",  "webp", "avif", "ico",  "bmp",
      "woff", "woff2", "ttf", "otf", "pdf",  "wasm", "mp4",  "webm", "mp3",
      "ogg",  "wav", "zip",  "gz"};

  const std::string mime_value = BaseMime(mime);
  const bool generic_binary =
      mime_value == "application/octet-stream" ||
      mime_value == "binary/octet-stream";
  const auto mime_it = kMimeExtensions.find(mime_value);
  if (!mime_value.empty() && !generic_binary && mime_it != kMimeExtensions.end()) {
    return mime_it->second;
  }
  if (mime_value.rfind("text/", 0) == 0) return "txt";
  if (mime_value.rfind("image/", 0) == 0) return "img";
  if (mime_value.rfind("audio/", 0) == 0) return "audio";
  if (mime_value.rfind("video/", 0) == 0) return "video";
  if (mime_value.find("font") != std::string::npos) return "font";

  CefURLParts parts;
  std::string pathname;
  if (CefParseURL(ToCefString(url), parts)) {
    pathname = FromCefStringStruct(parts.path);
  }
  const size_t dot = pathname.find_last_of('.');
  if (dot != std::string::npos) {
    std::string ext = pathname.substr(dot + 1);
    std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char ch) {
      return static_cast<char>(std::tolower(ch));
    });
    if (std::find(kUrlExtensions.begin(), kUrlExtensions.end(), ext) !=
        kUrlExtensions.end()) {
      return ext == "jpeg" ? "jpg" : ext;
    }
  }
  if (generic_binary && mime_it != kMimeExtensions.end()) return mime_it->second;
  return base64_encoded ? "bin" : "txt";
}

std::string FileUrlFromPath(const std::string& path) {
  std::string slash_path = path;
  std::replace(slash_path.begin(), slash_path.end(), '\\', '/');
  std::string result = "file:///";
  if (!slash_path.empty() && slash_path[0] == '/') {
    // UNC paths start with two slashes and need the file:// prefix differently.
    result = "file://";
  }
  static const char* kHex = "0123456789ABCDEF";
  for (unsigned char ch : slash_path) {
    const bool safe = std::isalnum(ch) || ch == '-' || ch == '.' || ch == '_' ||
                      ch == '~' || ch == '/' || ch == ':';
    if (safe) {
      result.push_back(static_cast<char>(ch));
    } else {
      result.push_back('%');
      result.push_back(kHex[ch >> 4]);
      result.push_back(kHex[ch & 0x0F]);
    }
  }
  return result;
}

CefString ToCefString(const std::string& text) {
  return CefString(text);
}

std::string FromCefString(const CefString& text) {
  return CefStringToUtf8(text);
}

std::string FromCefStringStruct(const cef_string_t& value) {
  CefString wrapped(&value);
  return wrapped.ToString();
}

CefRefPtr<CefDictionaryValue> MakeDictionary() {
  return CefDictionaryValue::Create();
}

CefRefPtr<CefListValue> MakeList() { return CefListValue::Create(); }

CefRefPtr<CefValue> MakeValue(CefRefPtr<CefDictionaryValue> dictionary) {
  CefRefPtr<CefValue> value = CefValue::Create();
  value->SetDictionary(dictionary);
  return value;
}

std::string JsonFromValue(CefRefPtr<CefValue> value, bool pretty) {
  if (!value) return "null";
  return CefWriteJSON(value, pretty ? JSON_WRITER_PRETTY_PRINT
                                    : JSON_WRITER_DEFAULT)
      .ToString();
}

std::string JsonFromDictionary(CefRefPtr<CefDictionaryValue> dictionary,
                               bool pretty) {
  if (!dictionary) return "{}";
  CefRefPtr<CefValue> value = CefValue::Create();
  value->SetDictionary(dictionary);
  return JsonFromValue(value, pretty);
}

std::string HtmlSafeJson(const std::string& json) {
  std::string out;
  out.reserve(json.size() + 64);
  for (char ch : json) {
    switch (ch) {
      case '<':
        out += "\\u003c";
        break;
      case '>':
        out += "\\u003e";
        break;
      case '&':
        out += "\\u0026";
        break;
      default:
        out.push_back(ch);
        break;
    }
  }
  return out;
}

}  // namespace simbrowser
