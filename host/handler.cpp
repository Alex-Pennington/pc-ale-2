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
#include <cctype>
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
    // Strip host-only settings. Preserve line numbers for the library parser.
    std::ifstream file(path);
    if (!file) throw invalid("cannot open");
    const std::regex setting(R"re(^\s*emcon\s*=\s*(on|off|"on"|"off")\s*(#.*)?$)re");
    const std::regex exclusions(R"re(^\s*exclude-addresses\s*=\s*(?:"([^"]*)"|([^"#]*?))\s*(?:#.*)?$)re");
    const std::regex spectrum(R"(^\s*spectrum\s*=\s*([^#]*?)\s*(?:#.*)?$)");
    bool seen_spectrum = false;
    bool seen_exclusions = false;
    std::string config, line;
    bool seen_emcon = false;
    set_emcon(true);
    while (std::getline(file, line)) {
        std::smatch match;
        if (std::regex_match(line, match, setting)) {
            if (seen_emcon) throw invalid("duplicate emcon");
            seen_emcon = true;
            set_emcon(match[1] == "on" || match[1] == "\"on\"");
        } else if (std::regex_match(line, match, spectrum)) {
            if (seen_spectrum) throw invalid("duplicate spectrum");
            seen_spectrum = true;
            if (match[1] == "off" || match[1] == "\"off\"") spectrum_enabled_ = false;
            else if (match[1] != "on" && match[1] != "\"on\"")
                throw invalid("expected spectrum = on or off");
        } else if (std::regex_match(line, match, exclusions)) {
            if (seen_exclusions) throw invalid("duplicate exclude-addresses");
            seen_exclusions = true;
            exclusions_path_ = match[1].matched ? match[1].str() : match[2].str();
        } else {
            config += line;
        }
        config += '\n';
    }
    if (file.bad()) throw invalid("cannot read");
    reload_exclusions();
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

    // AleApi also handles writes and transmit commands. Admit only reads, operator calls, EMCON,
    // the scanner's hold and release (no transmit), and the operator's tuner calls (#4):
    // tuner_tune transmits, and the core takes it only with confirm Y, off EMCON, at most 25 W.
    // tuner_pre_tx and tuner_post_tx are the core's own keying steps, and tuner_set, _store,
    // _antenna, _channel and _recall are setup or the controller's; they stay refused.
    static constexpr std::string_view allowed[] = {
        "status", "channels_list", "channels_get_full", "channels_reload", "identity_get",
        "scanner_status", "heard_stations", "word_feed", "rx_log", "rx_raw", "receivers_status",
        "captures_list", "station_health", "station_log", "setup_status", "settings_list",
        "keying_settings", "guide_get", "guide_list", "guide_page_get", "guide_help",
        "guide_start", "help_ask", "emcon", "ale_calls",
        "ale_call_prepare", "ale_call_confirm", "ale_call_cancel", "ale_call_release",
        "scanner_hold", "scanner_release", "tuner_status", "tuner_bypass", "tuner_tune"
    };
    if (std::find(std::begin(allowed), std::end(allowed), cmd) != std::end(allowed)) {
        if (cmd != "help_ask" || !request.count("question"))
            return filter_reply(cmd, pna::AleApi::handle(*this, line));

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
    if (cmd == "spectrum_latest") {
        if (!spectrum_enabled_)
            return pna::with_store_mode(
                R"({"ok":true,"disabled":true,"status":"Waterfall off in station settings"})", "real");
        return pna::with_store_mode(spectrum_.latest(spectrum_path_), "real");
    }
    return pna::with_store_mode(R"({"ok":false,"error":"not in PC-ALE"})", "real");
}

namespace {
std::string uppercase(std::string address) {
    for (char& c : address) c = std::toupper(static_cast<unsigned char>(c));
    return address;
}
}

void pcale::Host::reload_exclusions() {
    if (exclusions_path_.empty()) return;
    std::error_code ec;
    const auto stamp = std::filesystem::last_write_time(exclusions_path_, ec);
    if (ec) {
        if (ec == std::errc::no_such_file_or_directory) {
            excluded_.clear();
            exclusions_mtime_.reset();
        }
        return;
    }
    if (exclusions_mtime_ == stamp) return;
    std::ifstream file(exclusions_path_);
    std::set<std::string> next;
    std::string line;
    while (std::getline(file, line)) {
        line = line.substr(0, line.find('#'));
        const auto first = line.find_first_not_of(" \t\r");
        if (first != std::string::npos)
            next.insert(uppercase(line.substr(first, line.find_last_not_of(" \t\r") - first + 1)));
    }
    if (!file.eof() || file.bad()) return; // Keep the previous list and retry on read errors.
    excluded_.swap(next);
    exclusions_mtime_ = stamp;
}

std::string pcale::Host::filter_reply(const std::string& cmd, const std::string& reply) {
    if (exclusions_path_.empty() || (cmd != "heard_stations" && cmd != "word_feed" &&
                                    cmd != "scanner_status" && cmd != "ale_calls")) return reply;
    std::lock_guard<std::mutex> lock(exclusions_mutex_);
    reload_exclusions();
    if (excluded_.empty()) return reply;

    using pna::JsonValue;
    JsonValue root;
    if (!pna::parse_json(reply, root) || !root.is_object())
        return pna::with_store_mode(R"({"ok":false,"error":"invalid station reply"})", "real");

    auto listed = [&](const JsonValue& address) { return excluded_.count(uppercase(address.s)) != 0; };
    auto hidden = [&](const JsonValue& row) {
        for (auto field : {"address", "caller", "from", "to", "called"}) {
            const auto* value = row.get(field);
            if (value && (listed(*value) || std::any_of(value->arr.begin(), value->arr.end(), listed)))
                return true;
        }
        return false;
    };
    bool changed = false;
    auto drop_rows = [&](JsonValue& parent, const char* name) {
        auto it = parent.obj.find(name);
        if (it == parent.obj.end()) return;
        auto& rows = it->second.arr;
        auto end = std::remove_if(rows.begin(), rows.end(), hidden);
        if (end != rows.end()) {
            rows.erase(end, rows.end());
            changed = true;
        }
    };
    if (cmd == "heard_stations") {
        drop_rows(root, "stations");
    } else if (cmd == "ale_calls") {
        for (auto name : {"calls", "linked", "answers"}) drop_rows(root, name);
        if (root.get("ale")) drop_rows(root.obj.at("ale"), "lqa");
    } else {
        // The core has already assembled each lead and its continuation words.
        // last_word carries signal data separately, with no address of its own.
        if (auto* last = root.get("last_word"); last && last->is_object()) {
            for (const auto& tx : root.obj.at("transmissions").arr) {
                if (tx.obj.at("end").n == last->obj.at("unix").n &&
                    tx.obj.at("channel").s == last->obj.at("channel").s &&
                    tx.obj.at("service").s == last->obj.at("service").s && hidden(tx)) {
                    root.obj.at("last_word") = {};
                    changed = true;
                    break;
                }
            }
        }
        drop_rows(root, "transmissions");
        if (auto* incoming = root.get("incoming"); incoming && incoming->is_object()) {
            bool hide = hidden(*incoming);
            if (!hide && cmd == "scanner_status") {
                // Scanner alerts omit called[]. Check the same alert in the word log.
                JsonValue feed;
                pna::parse_json(pna::AleApi::handle(*this, R"({"cmd":"word_feed","limit":1})"), feed);
                auto& alert = feed.obj["incoming"];
                hide = !alert.is_object() || hidden(alert) ||
                       alert.obj["caller"].s != incoming->obj.at("caller").s ||
                       alert.obj["end"].n != incoming->obj.at("end").n ||
                       alert.obj["channel"].s != incoming->obj.at("channel").s ||
                       alert.obj["service"].s != incoming->obj.at("service").s;
            }
            if (hide) {
                root.obj["incoming"] = {};
                if (cmd == "scanner_status") {
                    const auto* state = root.obj.at("scanner").get("state");
                    auto& view = root.obj.at("view").s;
                    if (!state || !root.obj.at("reachable").b) view = "no scanner";
                    else if (state->s == "scan") view = "scanning";
                    else if (state->s == "held") view = "hold";
                    else view = state->s;
                }
                changed = true;
            }
        }
    }
    return changed ? pna::json_text(root) : reply;
}
