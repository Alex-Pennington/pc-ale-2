#pragma once

#include "ale_host.h"
#include "channels.h"
#include "link_monitor.h"
#include "spectrum.h"

#include <memory>

namespace pcale {
class Host final : public pna::AleHost {
public:
    explicit Host(const std::string& path);
    std::string handle(const std::string& line);

    pna::ChannelPlan* channel_plan() override { return channels_.get(); }
    pna::LinkMonitor* link_monitor() const override { return monitor_.get(); }
    pna::GaleKey* gale_key() const override { return key_.get(); }
    const std::string& station() const override { return call_; }
    void note(const std::string&) override {}

private:
    Spectrum spectrum_;
    std::string spectrum_path_;
    std::string call_;
    std::unique_ptr<pna::ChannelPlan> channels_;
    std::unique_ptr<pna::GaleKey> key_;
    std::unique_ptr<pna::LinkMonitor> monitor_;
};
}
