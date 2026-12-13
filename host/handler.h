#pragma once

#include "ale_host.h"

namespace pcale {
class Host final : public pna::AleHost {
public:
    explicit Host(const std::string& path);
    std::string handle(const std::string& line);

    pna::GaleKey* gale_key() const override { return nullptr; }
    const std::string& station() const override { return call_; }
    bool emcon() override { return true; }
    void note(const std::string&) override {}

private:
    std::string call_;
};
}
