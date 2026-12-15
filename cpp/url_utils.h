#pragma once

#include <string>

namespace simbrowser {

struct AddressResult {
  bool ok = false;
  std::string kind;
  std::string url;
  std::string error;
};

AddressResult ResolveAddress(const std::string& raw_input);
bool IsAllowedAddressUrl(const std::string& url);
bool IsAllowedPopupUrl(const std::string& url);

}  // namespace simbrowser
