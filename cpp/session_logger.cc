#include "session_logger.h"

#include <algorithm>
#include <cctype>
#include <cstdio>
#include <filesystem>
#include <set>
#include <string>
#include <vector>

#include "include/cef_version.h"
#include "network_markdown.h"
#include "report_writer.h"
#include "util.h"

namespace simbrowser {

namespace {

constexpr int kMaxSavedBodyBytes = 16 * 1024 * 1024;

const std::set<std::string> kClickTypes = {"click", "dblclick", "auxclick",
                                           "contextmenu"};
const std::set<std::string> kInputTypes = {"input", "change", "submit"};
const std::set<std::string> kConsoleTypes = {"console", "exception", "log"};
const std::set<std::string> kErrorTypes = {"exception", "page-error"};

std::string RuntimeChromeVersion() {
  return std::to_string(CHROME_VERSION_MAJOR) + "." +
         std::to_string(CHROME_VERSION_MINOR) + "." +
         std::to_string(CHROME_VERSION_BUILD) + "." +
         std::to_string(CHROME_VERSION_PATCH);
}

std::string RuntimeCefVersion() {
  return std::to_string(CEF_VERSION_MAJOR) + "." +
         std::to_string(CEF_VERSION_MINOR) + "." +
         std::to_string(CEF_VERSION_PATCH);
}

std::string GetStringField(CefRefPtr<CefDictionaryValue> dictionary,
                           const char* key) {
  if (!dictionary || !dictionary->HasKey(key)) return std::string();
  if (dictionary->GetType(key) != VTYPE_STRING) return std::string();
  return dictionary->GetString(key).ToString();
}

void SetStringField(CefRefPtr<CefDictionaryValue> dictionary,
                    const char* key,
                    const std::string& value) {
  dictionary->SetString(ToCefString(key), ToCefString(value));
}

std::string MakeEventId(size_t sequence) {
  char buffer[32] = {};
  std::snprintf(buffer, sizeof(buffer), "evt-%06zu", sequence);
  return buffer;
}

std::string MakeNetworkId(int sequence) {
  char buffer[32] = {};
  std::snprintf(buffer, sizeof(buffer), "net-%06d", sequence);
  return buffer;
}

std::string SanitizeExtension(const std::string& extension) {
  std::string result;
  for (unsigned char ch : extension) {
    if (std::isalnum(ch)) result.push_back(static_cast<char>(std::tolower(ch)));
  }
  if (result.empty()) result = "bin";
  return result;
}

}  // namespace

SessionLogger::SessionLogger() = default;
SessionLogger::~SessionLogger() { FlushAndCloseLogs(); }

bool SessionLogger::Init() {
  if (initialized_) return true;

  logs_root_ = GetEnvUtf8("SIM_BROWSER_LOG_DIR");
  if (logs_root_.empty()) {
    logs_root_ = JoinPath(ExeDirectoryUtf8(), "logs");
  }
  if (!EnsureDirectory(logs_root_)) return false;

  const std::string base_id = "session-" + SessionStampLocal();
  std::string candidate = base_id;
  int suffix = 1;
  while (FileExists(JoinPath(logs_root_, candidate))) {
    ++suffix;
    candidate = base_id + "-" + std::to_string(suffix);
  }
  session_id_ = candidate;
  session_dir_ = JoinPath(logs_root_, session_id_);
  if (!EnsureDirectory(session_dir_)) return false;
  if (!EnsureDirectory(JoinPath(session_dir_, "bodies"))) return false;
  if (!EnsureDirectory(JoinPath(session_dir_, "screenshots"))) return false;

  const std::filesystem::path events_path(
      Utf8ToWide(JoinPath(session_dir_, "events.jsonl")));
  const std::filesystem::path network_path(
      Utf8ToWide(JoinPath(session_dir_, "network.jsonl")));
  events_file_.open(events_path, std::ios::binary | std::ios::trunc);
  network_file_.open(network_path, std::ios::binary | std::ios::trunc);
  if (!events_file_.is_open() || !network_file_.is_open()) {
    FlushAndCloseLogs();
    return false;
  }

  start_ms_ = NowUnixMs();
  started_at_ = IsoFromUnixMs(start_ms_);
  accepting_ = true;
  initialized_ = true;

  BuildSessionMetadata();
  if (!WriteSessionFile()) return false;
  GenerateNetworkMarkdown();
  return true;
}

void SessionLogger::Finalize() {
  if (!initialized_ || finalized_) return;
  accepting_ = false;
  finalized_ = true;

  end_ms_ = NowUnixMs();
  ended_at_ = IsoFromUnixMs(end_ms_);
  session_meta_->SetString("status", "closed");
  session_meta_->SetString("endedAt", ToCefString(ended_at_));
  WriteSessionFile();

  CefRefPtr<CefDictionaryValue> summary = BuildSummary();
  WriteSummaryFile(summary);
  FlushAndCloseLogs();

  GenerateReport();
  GenerateNetworkMarkdown();

  if (session_meta_) {
    if (!last_report_error_.empty()) {
      SetStringField(session_meta_, "reportError", last_report_error_);
    }
    if (!last_markdown_error_.empty()) {
      SetStringField(session_meta_, "networkMarkdownError", last_markdown_error_);
    }
    WriteSessionFile();
  }
}

void SessionLogger::BuildSessionMetadata() {
  session_meta_ = MakeDictionary();
  session_meta_->SetInt("schemaVersion", 1);
  SetStringField(session_meta_, "id", session_id_);
  session_meta_->SetString("status", "recording");
  SetStringField(session_meta_, "startedAt", started_at_);
  session_meta_->SetNull("endedAt");

  CefRefPtr<CefDictionaryValue> app = MakeDictionary();
  SetStringField(app, "name", "SimBrowser");
  SetStringField(app, "version", "1.0.0");
  app->SetBool("packaged", false);
  session_meta_->SetDictionary("app", app);

  CefRefPtr<CefDictionaryValue> runtime = MakeDictionary();
  SetStringField(runtime, "cef", RuntimeCefVersion());
  SetStringField(runtime, "chrome", RuntimeChromeVersion());
  SetStringField(runtime, "platform", "win32");
  SetStringField(runtime, "arch", "x64");
  session_meta_->SetDictionary("runtime", runtime);

  CefRefPtr<CefDictionaryValue> environment = MakeDictionary();
  SetStringField(environment, "osRelease", WindowsVersionString());
  SetStringField(environment, "locale", "zh-CN");
  SetStringField(environment, "logsRoot", logs_root_);
  SetStringField(environment, "userData", LocalAppDataDirectory());
  session_meta_->SetDictionary("environment", environment);

  CefRefPtr<CefDictionaryValue> capture = MakeDictionary();
  CefRefPtr<CefDictionaryValue> user_actions = MakeDictionary();
  CefRefPtr<CefListValue> event_types = MakeList();
  const std::vector<std::string> names = {
      "click", "dblclick", "auxclick", "contextmenu", "input", "change",
      "submit", "focusin", "keydown", "scroll", "copy", "cut", "paste"};
  event_types->SetSize(names.size());
  for (size_t i = 0; i < names.size(); ++i) {
    event_types->SetString(i, ToCefString(names[i]));
  }
  user_actions->SetList("events", event_types);
  user_actions->SetBool("geometry", true);
  user_actions->SetBool("elementSelector", true);
  user_actions->SetBool("targetMetadata", true);
  user_actions->SetBool("iframeFrames", true);
  SetStringField(user_actions, "passwordFieldValues", "masked");
  SetStringField(user_actions, "hiddenFieldValues", "masked");
  capture->SetDictionary("userActions", user_actions);

  CefRefPtr<CefDictionaryValue> network = MakeDictionary();
  SetStringField(network, "engine", "Chrome DevTools Protocol 1.3");
  network->SetBool("requestsAndResponses", true);
  network->SetBool("headers", true);
  network->SetBool("requestBodies", true);
  network->SetBool("responseBodies", true);
  network->SetBool("webSockets", false);
  network->SetInt("maxResourceBufferBytes", 16 * 1024 * 1024);
  network->SetInt("maxTotalBufferBytes", 128 * 1024 * 1024);
  network->SetInt("maxPostDataBytes", 64 * 1024);
  network->SetInt("maxSavedBodyBytes", kMaxSavedBodyBytes);
  capture->SetDictionary("network", network);

  CefRefPtr<CefDictionaryValue> console = MakeDictionary();
  console->SetBool("runtimeConsole", true);
  console->SetBool("uncaughtExceptions", true);
  console->SetBool("browserLogEntries", false);
  capture->SetDictionary("console", console);

  CefRefPtr<CefDictionaryValue> artifacts = MakeDictionary();
  artifacts->SetBool("clickScreenshots", true);
  artifacts->SetBool("pageLoadScreenshots", true);
  SetStringField(artifacts, "screenshotFormat", "png");
  capture->SetDictionary("artifacts", artifacts);

  session_meta_->SetDictionary("capture", capture);

  session_meta_->SetDictionary("files", BuildFilesDictionary());
}

CefRefPtr<CefDictionaryValue> SessionLogger::BuildFilesDictionary() const {
  CefRefPtr<CefDictionaryValue> files = MakeDictionary();
  SetStringField(files, "session", "session.json");
  SetStringField(files, "events", "events.jsonl");
  SetStringField(files, "network", "network.jsonl");
  SetStringField(files, "networkMarkdown", "network.md");
  SetStringField(files, "report", "report.html");
  SetStringField(files, "summary", "summary.json");
  SetStringField(files, "bodies", "bodies/");
  SetStringField(files, "screenshots", "screenshots/");
  return files;
}

bool SessionLogger::WriteSessionFile() {
  if (!session_meta_ || session_dir_.empty()) return false;
  const std::string json = JsonFromDictionary(session_meta_, true) + "\n";
  return WriteTextFile(JoinPath(session_dir_, "session.json"), json);
}

bool SessionLogger::WriteSummaryFile(CefRefPtr<CefDictionaryValue> summary) {
  if (!summary || session_dir_.empty()) return false;
  const std::string json = JsonFromDictionary(summary, true) + "\n";
  return WriteTextFile(JoinPath(session_dir_, "summary.json"), json);
}

void SessionLogger::FlushAndCloseLogs() {
  if (events_file_.is_open()) {
    events_file_.flush();
    events_file_.close();
  }
  if (network_file_.is_open()) {
    network_file_.flush();
    network_file_.close();
  }
}

std::string SessionLogger::RecordEvent(
    const std::string& type,
    const std::string& tab_id,
    const std::string& page_url,
    const std::string& page_title,
    CefRefPtr<CefDictionaryValue> data,
    const std::string& timestamp_override) {
  if (!initialized_ || !accepting_) return std::string();

  const size_t sequence = ++event_seq_;
  const std::string id = MakeEventId(sequence);
  std::string timestamp = timestamp_override;
  if (timestamp.size() < 19) timestamp = IsoUtcNow();
  CefRefPtr<CefDictionaryValue> payload = data ? data : MakeDictionary();

  const std::string payload_level = GetStringField(payload, "level");
  CefRefPtr<CefDictionaryValue> event = MakeDictionary();
  SetStringField(event, "id", id);
  SetStringField(event, "type", type);
  SetStringField(event, "ts", timestamp);
  SetStringField(event, "tabId", tab_id);
  SetStringField(event, "pageUrl", page_url);
  SetStringField(event, "pageTitle", page_title);
  event->SetDictionary("data", payload);

  events_.push_back(event);
  WriteJsonLine(&events_file_, event);

  if (kClickTypes.count(type)) ++click_count_;
  if (kInputTypes.count(type)) ++input_count_;
  if (type == "navigation") ++navigation_count_;
  if (kConsoleTypes.count(type)) ++console_count_;
  if (type == "screenshot") ++screenshot_count_;
  if (kErrorTypes.count(type)) ++error_count_;
  if (type == "console") {
    if (payload_level == "error" || payload_level == "assert") ++error_count_;
  }
  if (type == "log" && payload_level == "error") {
    ++error_count_;
  }

  return id;
}

std::string SessionLogger::ReserveNetworkId() {
  return MakeNetworkId(++network_seq_);
}

void SessionLogger::AddNetworkRecord(CefRefPtr<CefDictionaryValue> record) {
  if (!initialized_ || finalized_ || !record) return;
  network_.push_back(record);
  WriteJsonLine(&network_file_, record);

  ++network_count_;
  if (GetStringField(record, "state") == "failed") ++failed_network_count_;
  if (record->HasKey("bodySize")) {
    const CefValueType type = record->GetType("bodySize");
    if (type == VTYPE_INT) {
      response_bytes_ += record->GetInt("bodySize");
    } else if (type == VTYPE_DOUBLE) {
      response_bytes_ += static_cast<int64_t>(record->GetDouble("bodySize"));
    }
  }
  MarkNetworkMarkdownDirty();
}

std::string SessionLogger::SaveBody(const std::string& network_id,
                                    const std::string& extension,
                                    const std::string& bytes) {
  if (!initialized_ || !accepting_) return std::string();
  if (bytes.size() > static_cast<size_t>(kMaxSavedBodyBytes)) return std::string();
  const std::string clean_extension = SanitizeExtension(extension);
  const std::string filename = network_id + "." + clean_extension;
  const std::string full_path = JoinPath(JoinPath(session_dir_, "bodies"), filename);
  if (!WriteTextFile(full_path, bytes)) return std::string();
  return "bodies/" + filename;
}

std::string SessionLogger::SaveScreenshot(const std::string& kind,
                                          const std::string& source_event_id,
                                          const std::string& bytes) {
  if (!initialized_ || !accepting_ || bytes.empty()) return std::string();
  const std::string safe_kind = kind == "click" ? "click" : "page";
  std::string safe_id;
  safe_id.reserve(source_event_id.size());
  for (const unsigned char ch : source_event_id) {
    if (std::isalnum(ch) || ch == '-' || ch == '_') {
      safe_id.push_back(static_cast<char>(ch));
    }
  }
  if (safe_id.empty()) return std::string();
  const std::string filename = safe_kind + "-" + safe_id + ".png";
  const std::string full_path =
      JoinPath(JoinPath(session_dir_, "screenshots"), filename);
  if (!WriteTextFile(full_path, bytes)) return std::string();
  return "screenshots/" + filename;
}

bool SessionLogger::GenerateNetworkMarkdown() {
  if (!initialized_) return false;
  const std::string report_path = JoinPath(session_dir_, "report.html");
  const std::string markdown = RenderNetworkMarkdown(
      session_meta_, network_, IsoUtcNow(), session_dir_, FileExists(report_path));
  if (!WriteTextFile(JoinPath(session_dir_, "network.md"), markdown)) {
    last_markdown_error_ = "无法写入 network.md";
    network_markdown_dirty_ = true;
    return false;
  }
  network_markdown_dirty_ = false;
  last_markdown_error_.clear();
  return true;
}

bool SessionLogger::GenerateReport() {
  if (!initialized_) return false;
  ReportWriteOptions options;
  options.max_events = 3000;
  options.max_network = 3000;
  options.template_path =
      JoinPath(JoinPath(ExeDirectoryUtf8(), "web"), "report\\template.html");
  std::string error;
  CefRefPtr<CefDictionaryValue> report_summary = BuildSummary();
  const bool ok = WriteReportHtml(options, JoinPath(session_dir_, "report.html"),
                                  session_meta_, report_summary, events_,
                                  network_, IsoUtcNow(), &error);
  if (!ok) {
    last_report_error_ = error.empty() ? "生成 HTML 报告失败" : error;
    return false;
  }
  last_report_error_.clear();
  network_markdown_dirty_ = true;
  return true;
}

void SessionLogger::RefreshNetworkMarkdownIfDirty() {
  if (!initialized_ || !network_markdown_dirty_) return;
  GenerateNetworkMarkdown();
}

void SessionLogger::MarkNetworkMarkdownDirty() {
  network_markdown_dirty_ = true;
}

CefRefPtr<CefDictionaryValue> SessionLogger::BuildStatsForUi() const {
  CefRefPtr<CefDictionaryValue> stats = MakeDictionary();
  stats->SetInt("events", static_cast<int>(events_.size()));
  stats->SetInt("clicks", click_count_);
  stats->SetInt("inputs", input_count_);
  stats->SetInt("navigations", navigation_count_);
  stats->SetInt("console", console_count_);
  stats->SetInt("errors", error_count_);
  stats->SetInt("screenshots", screenshot_count_);
  stats->SetInt("network", network_count_);
  stats->SetInt("failedRequests", failed_network_count_);
  stats->SetDouble("responseBytes", static_cast<double>(response_bytes_));
  stats->SetBool("accepting", accepting_);
  return stats;
}

CefRefPtr<CefDictionaryValue> SessionLogger::BuildSummary() const {
  CefRefPtr<CefDictionaryValue> summary = MakeDictionary();
  summary->SetInt("schemaVersion", 1);
  SetStringField(summary, "sessionId", session_id_);
  const std::string status = GetStringField(session_meta_, "status");
  SetStringField(summary, "status", status);
  SetStringField(summary, "startedAt", started_at_);
  if (finalized_ || !ended_at_.empty()) {
    SetStringField(summary, "endedAt", ended_at_);
  } else {
    summary->SetNull("endedAt");
  }
  int64_t duration_ms = 0;
  if (end_ms_ > 0) {
    duration_ms = end_ms_ - start_ms_;
  } else {
    duration_ms = NowUnixMs() - start_ms_;
  }
  summary->SetDouble("durationMs", static_cast<double>(std::max<int64_t>(0, duration_ms)));
  summary->SetDictionary("stats", BuildStatsForUi());
  summary->SetDictionary("files", BuildFilesDictionary());
  return summary;
}

bool SessionLogger::WriteJsonLine(std::ofstream* stream,
                                  CefRefPtr<CefDictionaryValue> record) {
  if (!stream || !stream->is_open() || !record) return false;
  *stream << JsonFromDictionary(record, false) << '\n';
  stream->flush();
  return stream->good();
}

}  // namespace simbrowser
