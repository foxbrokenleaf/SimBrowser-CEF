#include "report_writer.h"

#include <algorithm>
#include <string>
#include <vector>

#include "util.h"

namespace simbrowser {

namespace {

CefRefPtr<CefListValue> BuildRecordList(
    const std::vector<CefRefPtr<CefDictionaryValue>>& records,
    size_t limit) {
  const size_t start = records.size() > limit ? records.size() - limit : 0;
  const size_t count = records.size() - start;
  CefRefPtr<CefListValue> list = CefListValue::Create();
  list->SetSize(count);
  for (size_t i = 0; i < count; ++i) {
    CefRefPtr<CefDictionaryValue> item = records[start + i];
    list->SetDictionary(i, item ? item->Copy(false) : MakeDictionary());
  }
  return list;
}

}  // namespace

bool WriteReportHtml(
    const ReportWriteOptions& options,
    const std::string& output_path,
    CefRefPtr<CefDictionaryValue> session,
    CefRefPtr<CefDictionaryValue> summary,
    const std::vector<CefRefPtr<CefDictionaryValue>>& events,
    const std::vector<CefRefPtr<CefDictionaryValue>>& network,
    const std::string& generated_at,
    std::string* error) {
  std::string template_html;
  if (!ReadTextFile(options.template_path, &template_html)) {
    if (error) *error = "无法读取报告模板：" + options.template_path;
    return false;
  }

  const size_t max_events = std::max<size_t>(1, options.max_events);
  const size_t max_network = std::max<size_t>(1, options.max_network);
  CefRefPtr<CefListValue> event_list = BuildRecordList(events, max_events);
  CefRefPtr<CefListValue> network_list = BuildRecordList(network, max_network);

  CefRefPtr<CefDictionaryValue> totals = MakeDictionary();
  totals->SetInt("eventsTotal", static_cast<int>(events.size()));
  totals->SetInt("eventsShown", static_cast<int>(event_list->GetSize()));
  totals->SetInt("networkTotal", static_cast<int>(network.size()));
  totals->SetInt("networkShown", static_cast<int>(network_list->GetSize()));

  CefRefPtr<CefDictionaryValue> root = MakeDictionary();
  root->SetString("generatedAt", ToCefString(generated_at));
  if (session) root->SetDictionary("session", session->Copy(false));
  if (summary) root->SetDictionary("summary", summary->Copy(false));
  root->SetList("events", event_list);
  root->SetList("network", network_list);
  root->SetDictionary("totals", totals);

  const std::string json = HtmlSafeJson(JsonFromValue(MakeValue(root), false));
  const std::string marker = "/*__REPORT_DATA__*/";
  const size_t marker_pos = template_html.find(marker);
  if (marker_pos == std::string::npos) {
    if (error) *error = "报告模板缺少数据占位符";
    return false;
  }
  std::string html = template_html;
  html.replace(marker_pos, marker.size(), json);
  if (!WriteTextFile(output_path, html)) {
    if (error) *error = "无法写入报告：" + output_path;
    return false;
  }
  return true;
}

}  // namespace simbrowser
