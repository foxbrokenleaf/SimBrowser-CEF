#pragma once

#include <cstdint>
#include <fstream>
#include <string>
#include <vector>

#include "include/cef_values.h"

namespace simbrowser {

class SessionLogger {
 public:
  SessionLogger();
  ~SessionLogger();

  SessionLogger(const SessionLogger&) = delete;
  SessionLogger& operator=(const SessionLogger&) = delete;

  bool Init();
  void Finalize();

  bool initialized() const { return initialized_; }
  bool finalized() const { return finalized_; }
  bool accepting() const { return accepting_; }
  const std::string& session_id() const { return session_id_; }
  const std::string& session_dir() const { return session_dir_; }
  const std::string& logs_root() const { return logs_root_; }

  std::string RecordEvent(const std::string& type,
                          const std::string& tab_id,
                          const std::string& page_url,
                          const std::string& page_title,
                          CefRefPtr<CefDictionaryValue> data,
                          const std::string& timestamp_override = std::string());

  std::string ReserveNetworkId();
  void AddNetworkRecord(CefRefPtr<CefDictionaryValue> record);

  std::string SaveBody(const std::string& network_id,
                       const std::string& extension,
                       const std::string& bytes);
  std::string SaveScreenshot(const std::string& kind,
                             const std::string& source_event_id,
                             const std::string& bytes);

  bool GenerateNetworkMarkdown();
  bool GenerateReport();
  void RefreshNetworkMarkdownIfDirty();
  void MarkNetworkMarkdownDirty();
  bool network_markdown_dirty() const { return network_markdown_dirty_; }

  CefRefPtr<CefDictionaryValue> BuildStatsForUi() const;
  CefRefPtr<CefDictionaryValue> BuildSummary() const;

  const std::vector<CefRefPtr<CefDictionaryValue>>& events() const {
    return events_;
  }
  const std::vector<CefRefPtr<CefDictionaryValue>>& network() const {
    return network_;
  }

  const std::string& last_report_error() const { return last_report_error_; }
  const std::string& last_markdown_error() const { return last_markdown_error_; }

 private:
  void BuildSessionMetadata();
  CefRefPtr<CefDictionaryValue> BuildFilesDictionary() const;
  bool WriteSessionFile();
  bool WriteSummaryFile(CefRefPtr<CefDictionaryValue> summary);
  void FlushAndCloseLogs();
  bool WriteJsonLine(std::ofstream* stream, CefRefPtr<CefDictionaryValue> record);

  bool initialized_ = false;
  bool finalized_ = false;
  bool accepting_ = false;
  bool network_markdown_dirty_ = false;

  std::string logs_root_;
  std::string session_dir_;
  std::string session_id_;
  std::string started_at_;
  std::string ended_at_;
  int64_t start_ms_ = 0;
  int64_t end_ms_ = 0;

  std::ofstream events_file_;
  std::ofstream network_file_;
  CefRefPtr<CefDictionaryValue> session_meta_;

  std::vector<CefRefPtr<CefDictionaryValue>> events_;
  std::vector<CefRefPtr<CefDictionaryValue>> network_;

  size_t event_seq_ = 0;
  int network_seq_ = 0;
  int click_count_ = 0;
  int input_count_ = 0;
  int navigation_count_ = 0;
  int console_count_ = 0;
  int error_count_ = 0;
  int screenshot_count_ = 0;
  int network_count_ = 0;
  int failed_network_count_ = 0;
  int64_t response_bytes_ = 0;

  std::string last_report_error_;
  std::string last_markdown_error_;
};

}  // namespace simbrowser
