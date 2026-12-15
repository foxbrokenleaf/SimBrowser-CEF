#pragma once

#include <string>
#include <vector>

#include "include/cef_values.h"

namespace simbrowser {

struct ReportWriteOptions {
  size_t max_events = 3000;
  size_t max_network = 3000;
  std::string template_path;
};

bool WriteReportHtml(
    const ReportWriteOptions& options,
    const std::string& output_path,
    CefRefPtr<CefDictionaryValue> session,
    CefRefPtr<CefDictionaryValue> summary,
    const std::vector<CefRefPtr<CefDictionaryValue>>& events,
    const std::vector<CefRefPtr<CefDictionaryValue>>& network,
    const std::string& generated_at,
    std::string* error);

}  // namespace simbrowser
