#pragma once

#include <string>
#include <vector>

#include "include/cef_values.h"

namespace simbrowser {

std::string RenderNetworkMarkdown(
    CefRefPtr<CefDictionaryValue> session,
    const std::vector<CefRefPtr<CefDictionaryValue>>& records,
    const std::string& generated_at,
    const std::string& session_dir,
    bool report_exists);

}  // namespace simbrowser
