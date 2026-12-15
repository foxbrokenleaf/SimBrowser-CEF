#pragma once

#include <cstdint>
#include <string>

#include "include/cef_values.h"

namespace simbrowser {

std::string WideToUtf8(const std::wstring& text);
std::wstring Utf8ToWide(const std::string& text);

std::wstring ExeDirectoryWide();
std::string ExeDirectoryUtf8();
std::string JoinPath(const std::string& left, const std::string& right);
std::string GetEnvUtf8(const char* name);
std::string LocalAppDataDirectory();
std::string WindowsVersionString();

bool EnsureDirectory(const std::string& path);
bool FileExists(const std::string& path);
bool ReadTextFile(const std::string& path, std::string* contents);
bool WriteTextFile(const std::string& path, const std::string& contents);
bool AppendTextFile(const std::string& path, const std::string& contents);

int64_t NowUnixMs();
std::string IsoUtcNow();
std::string IsoFromUnixMs(int64_t unix_ms);
std::string SessionStampLocal();
std::string FormatLocalDateTime(const std::string& iso, bool with_ms);
std::string FormatClock(const std::string& iso);
std::string FormatDuration(int64_t ms);
std::string FormatBytes(int64_t bytes);
std::string LocalTimeZoneLabel();

std::string Utf8Prefix(const std::string& text, size_t max_chars);

std::string BaseMime(const std::string& mime);
bool IsTextualMime(const std::string& mime);
std::string ExtensionForBody(const std::string& mime,
                             const std::string& url,
                             bool base64_encoded);

std::string FileUrlFromPath(const std::string& path);

CefString ToCefString(const std::string& text);
std::string FromCefString(const CefString& text);
std::string FromCefStringStruct(const cef_string_t& value);
CefRefPtr<CefDictionaryValue> MakeDictionary();
CefRefPtr<CefListValue> MakeList();
CefRefPtr<CefValue> MakeValue(CefRefPtr<CefDictionaryValue> dictionary);
std::string JsonFromValue(CefRefPtr<CefValue> value, bool pretty = false);
std::string JsonFromDictionary(CefRefPtr<CefDictionaryValue> dictionary,
                               bool pretty = false);
std::string HtmlSafeJson(const std::string& json);

}  // namespace simbrowser
