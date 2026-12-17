#include "handler.h"
#include "ale_api.h"
#include "config.h"
#include "frame.h"
#include "help_ask.h"
#include "json.h"
#include "settings.h"
#include "station_view.h"
#include "store_mode.h"

#include <algorithm>
#include <charconv>
#include <fstream>
#include <iterator>
#include <map>
#include <regex>
#include <stdexcept>
#include <string_view>
#include <vector>

pcale::Host::Host(const std::string& path) {
    std::vector<std::string> args;
    std::string error;
    const auto invalid = [&](const std::string& why) {
        return std::runtime_error("Invalid station file " + path + ": " + why);
    };
    // emcon is a host-only setting. Preserve line numbers for the library parser.
    std::ifstream file(path);
    if (!file) throw invalid("cannot open");
    const std::regex setting(R"re(^\s*emcon\s*=\s*(on|off|"on"|"off")\s*(#.*)?$)re");
    std::string config, line;
    bool seen_emcon = false;
    set_emcon(true);
    while (std::getline(file, line)) {
        std::smatch match;
        if (std::regex_match(line, match, setting)) {
            if (seen_emcon) throw invalid("duplicate emcon");
            seen_emcon = true;
            set_emcon(match[1] == "on" || match[1] == "\"on\"");
        } else {
            config += line;
        }
        config += '\n';
    }
    if (file.bad()) throw invalid("cannot read");
    if (!pna::read_config_text(config, &args, &error)) throw invalid(error);
    // args_map keeps the last value. Preserve the single-station startup check.
    if (std::count(args.begin(), args.end(), "--station") > 1)
        throw std::runtime_error("Invalid station file " + path + ": duplicate station");
    pna::settings::Start start;
    start.config = pna::settings::args_map(args);
    if (start.config.count("db-dir")) start.db_dir = start.config.at("db-dir");
    if (start.config.count("gale-dir")) start.gale_dir = start.config.at("gale-dir");
    pna::settings::init(start);
    pna::sv::set_paths(pna::sv::paths_from_settings());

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
    auto controller = pna::settings::value("controller-socket");
    if (controller.empty()) controller = pna::settings::value("gale-key-socket");
    if (via_controller && controller.empty())
        throw invalid("link = controller requires controller-socket");
    if (!controller.empty()) {
        int timeout = pna::kControllerTimeoutMs;
        auto value = pna::settings::value("controller-timeout-ms");
        if (value.empty()) value = pna::settings::value("gale-key-timeout-ms");
        if (!value.empty()) {
            const auto end = value.data() + value.size();
            auto result = std::from_chars(value.data(), end, timeout);
            if (result.ec != std::errc{} || result.ptr != end || timeout <= 0)
                throw invalid("invalid controller-timeout-ms");
        }
        auto link = std::make_shared<pna::GaleKeySocket>(controller, timeout);
        key_ = std::make_unique<pna::GaleKey>(link, "");
    }
    spectrum_path_ = pna::settings::value("link-socket");
    const auto socket = via_controller ? controller : spectrum_path_;
    if (!socket.empty()) {
        monitor_ = std::make_unique<pna::LinkMonitor>(socket, std::max(200, poll_ms), via_controller);
        monitor_->start();
    }
}

std::string pcale::Host::handle(const std::string& line) {
    std::map<std::string, std::string> request;
    if (!pna::parse_flat_object(line, request)) request.clear();
    const auto& cmd = request["cmd"];

    // AleApi also handles writes and transmit commands. Admit only reads, operator calls and EMCON.
    static constexpr std::string_view allowed[] = {
        "status", "channels_list", "channels_get_full", "channels_reload", "identity_get",
        "scanner_status", "heard_stations", "word_feed", "rx_log", "rx_raw", "receivers_status",
        "captures_list", "station_health", "station_log", "setup_status", "settings_list",
        "keying_settings", "guide_get", "guide_list", "guide_page_get", "guide_help",
        "guide_start", "help_ask", "emcon", "ale_calls",
        "ale_call_prepare", "ale_call_confirm", "ale_call_cancel", "ale_call_release"
    };
    if (std::find(std::begin(allowed), std::end(allowed), cmd) != std::end(allowed)) {
        if (cmd != "help_ask" || !request.count("question")) return pna::AleApi::handle(*this, line);

        // The core scrubs its station facts but passes operator text through.
        request["question"] = pna::help::scrub(request["question"], 2000);
        pna::JsonWriter safe;
        safe.begin_object();
        for (const auto& [name, value] : request) safe.field(name, value);
        safe.end_object();
        return pna::AleApi::handle(*this, safe.str());
    }

    const auto& expected = request["expect_store"];
    if (expected == "training") return pna::store_mismatch_reply(expected, "real");
    if (!expected.empty() && expected != "real")
        return pna::with_store_mode(R"({"ok":false,"error":"expect_store is real or training"})", "real");
    if (cmd == "spectrum_latest") return pna::with_store_mode(spectrum_.latest(spectrum_path_), "real");
    return pna::with_store_mode(R"({"ok":false,"error":"not in PC-ALE"})", "real");
}
