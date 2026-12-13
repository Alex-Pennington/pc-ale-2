#include "handler.h"
#include "ale_api.h"
#include "config.h"
#include "frame.h"
#include "json.h"
#include "settings.h"
#include "station_view.h"
#include "store_mode.h"

#include <algorithm>
#include <charconv>
#include <iterator>
#include <map>
#include <stdexcept>
#include <string_view>
#include <vector>

pcale::Host::Host(const std::string& path) {
    std::vector<std::string> args;
    std::string error;
    if (!pna::read_config(path, &args, &error))
        throw std::runtime_error("Invalid station file: " + error);
    // args_map keeps the last value. Preserve the single-station startup check.
    if (std::count(args.begin(), args.end(), "--station") > 1)
        throw std::runtime_error("Invalid station file " + path + ": duplicate station");
    pna::settings::Start start;
    start.config = pna::settings::args_map(args);
    if (start.config.count("db-dir")) start.db_dir = start.config.at("db-dir");
    if (start.config.count("gale-dir")) start.gale_dir = start.config.at("gale-dir");
    pna::settings::init(start);
    pna::sv::set_paths(pna::sv::paths_from_settings());

    const auto invalid = [&](const std::string& why) {
        return std::runtime_error("Invalid station file " + path + ": " + why);
    };
    call_ = pna::settings::value("station");
    if (!pna::valid_station(call_) || pna::is_broadcast(call_))
        throw invalid("expected station = CALL");

    channels_ = std::make_unique<pna::ChannelPlan>(start.db_dir + "/" + call_ + ".channels");
    if (!channels_->load(&error)) throw invalid(error);

    int poll_ms = 2000;
    const auto poll = pna::settings::value("link-poll-ms");
    if (!poll.empty()) {
        const auto end = poll.data() + poll.size();
        auto result = std::from_chars(poll.data(), end, poll_ms);
        if (result.ec != std::errc{} || result.ptr != end) throw invalid("invalid link-poll-ms");
    }
    const bool via_controller = pna::settings::value("link") == "controller";
    const auto socket = pna::settings::value(via_controller ? "controller-socket" : "link-socket");
    if (via_controller && socket.empty())
        throw invalid("link = controller requires controller-socket");
    if (!socket.empty()) {
        monitor_ = std::make_unique<pna::LinkMonitor>(socket, std::max(200, poll_ms), via_controller);
        monitor_->start();
    }
}

std::string pcale::Host::handle(const std::string& line) {
    std::map<std::string, std::string> request;
    if (!pna::parse_flat_object(line, request)) request.clear();
    const auto& cmd = request["cmd"];

    // AleApi also handles writes and transmit commands. Admit only P2 reads.
    static constexpr std::string_view reads[] = {
        "status", "channels_list", "channels_get_full", "channels_reload", "identity_get",
        "scanner_status", "heard_stations", "word_feed", "rx_log", "rx_raw", "receivers_status",
        "captures_list", "station_health", "station_log", "setup_status", "settings_list",
        "keying_settings", "guide_get", "guide_list", "guide_page_get", "guide_help",
        "guide_start", "help_ask"
    };
    if (std::find(std::begin(reads), std::end(reads), cmd) != std::end(reads))
        return pna::AleApi::handle(*this, line);

    const auto& expected = request["expect_store"];
    if (expected == "training") return pna::store_mismatch_reply(expected, "real");
    if (!expected.empty() && expected != "real")
        return pna::with_store_mode(R"({"ok":false,"error":"expect_store is real or training"})", "real");
    return pna::with_store_mode(R"({"ok":false,"error":"not in PC-ALE"})", "real");
}
