#include "handler.h"
#include "ale_api.h"
#include "config.h"
#include "frame.h"
#include "guide.h"
#include "json.h"
#include "settings.h"
#include "station_view.h"

#include <algorithm>
#include <charconv>
#include <map>
#include <sstream>
#include <stdexcept>
#include <vector>

pcale::Host::Host(const std::string& path) {
    std::vector<std::string> args;
    std::string error;
    if (!pna::read_config(path, &args, &error))
        throw std::runtime_error("Invalid station file: " + error);
    // appliance-core/src/main.cpp:535-538,585,598-637 and station_view.h:16-47.
    pna::settings::Start start;
    pna::sv::Paths paths;
    std::string socket;
    int poll_ms = 2000;
    const auto invalid = [&](const std::string& why) {
        return std::runtime_error("Invalid station file " + path + ": " + why);
    };
    for (size_t i = 0; i < args.size(); i += 2) {
        const auto& key = args[i];
        if (i + 1 == args.size()) throw invalid("unsupported setting");
        const auto& value = args[i + 1];
        if (key == "--station" && call_.empty()) call_ = value;
        else if (key == "--db-dir") start.db_dir = value;
        else if (key == "--gale-dir") paths.gale_dir = value;
        else if (key == "--words") paths.words = value;
        else if (key == "--scan-log") paths.scan_log = value;
        else if (key == "--wwv-dir") paths.wwv_dir = value;
        else if (key == "--gps-status") paths.gps = value;
        else if (key == "--health-file") paths.health = value;
        else if (key == "--idle-cpu-file") paths.idle_cpu = value;
        else if (key == "--engine-status") paths.engine_status = value;
        else if (key == "--lqa-db") paths.lqa_db = value;
        else if (key == "--favourites") paths.favourites = value;
        else if (key == "--own-address") paths.own = value;
        else if (key == "--terminal-dir") paths.terminal_dir = value;
        else if (key == "--modem-rx") paths.modem_rx = value;
        else if (key == "--modem-rx-fallback") paths.modem_rx_fallback = value;
        else if (key == "--scan-plan") paths.scan_plan = value;
        else if (key == "--radio-file") paths.radio = value;
        else if (key == "--radio-table") paths.radio_table = value;
        else if (key == "--store-root") paths.store_root = value;
        else if (key == "--captures") paths.captures = value;
        else if (key == "--captures-fallback") paths.captures_fallback = value;
        else if (key == "--outbox") paths.outbox = value;
        else if (key == "--radio-recordings") {
            std::istringstream folders(value);
            std::string folder;
            while (std::getline(folders, folder, ','))
                if (!folder.empty()) paths.radio_recordings.push_back(folder);
        } else if (key == "--link-socket") socket = value;
        else if (key == "--link-poll-ms") {
            const auto end = value.data() + value.size();
            auto result = std::from_chars(value.data(), end, poll_ms);
            if (result.ec != std::errc{} || result.ptr != end) throw invalid("invalid link-poll-ms");
        } else throw invalid("duplicate station or unsupported setting " + key);
    }
    if (!pna::valid_station(call_) || pna::is_broadcast(call_))
        throw invalid("expected station = CALL");

    // main.cpp:1000 and ops.cpp:264-268 use DB-DIR/STATION.channels.
    channels_ = std::make_unique<pna::ChannelPlan>(start.db_dir + "/" + call_ + ".channels");
    if (!channels_->load(&error)) throw invalid(error);

    // One station per process, as in tests/test_ale_only.cpp:161-172.
    start.config = pna::settings::args_map(args);
    if (!paths.gale_dir.empty()) start.gale_dir = paths.gale_dir;
    pna::settings::init(start);
    pna::sv::set_paths(paths);
    if (!socket.empty()) {
        monitor_ = std::make_unique<pna::LinkMonitor>(socket, std::max(200, poll_ms));
        monitor_->start();
    }
}

std::string pcale::Host::handle(const std::string& line) {
    std::map<std::string, std::string> request;
    const auto cmd = pna::parse_flat_object(line, request) ? request["cmd"] : "";

    // Both library dispatchers also accept writes. Admit only these reads.
    // api_channels.cpp:269-271 reloads only the controller table. Refresh
    // local labels separately and preserve AleApi's no-controller reply.
    if (cmd == "channels_reload") {
        std::string error;
        if (!channels_->load(&error))
            return pna::JsonWriter().begin_object().field("ok", false).field("error", error).end_object().str();
    }
    if (cmd == "setup_status" || cmd == "settings_list" || cmd == "channels_list" ||
        cmd == "channels_get_full" || cmd == "channels_reload" || cmd == "identity_get" ||
        cmd == "scanner_status" || cmd == "heard_stations" || cmd == "word_feed" ||
        cmd == "rx_log" || cmd == "receivers_status" || cmd == "captures_list" ||
        cmd == "station_health")
        return pna::AleApi::handle(*this, line);
    if (cmd == "guide_list" || cmd == "guide_get" || cmd == "guide_page_get" ||
        cmd == "guide_help" || cmd == "guide_start") {
        pna::guide::Library pages("");
        pna::guide::Context context;
        context.pages = &pages;
        context.steps = [] { return pna::guide::setup_steps(true); };
        if (auto reply = pna::guide::handle(context, cmd, request)) return *reply;
    }

    pna::JsonWriter reply;
    reply.begin_object();
    if (cmd != "status") {
        reply.field("ok", false).field("error", "not in PC-ALE");
    } else {
        // core-api.json requires the counters even without a message store.
        reply.field("ok", true)
             .field("station", station())
             .field("modem", "")
             .field("modem_ready", false)
             .field("sending", "")
             .field("emcon", emcon());
        for (auto name : {"queued", "sent", "acked", "failed", "received", "unacked",
                          "held", "cancelled", "overheard", "garbled", "unverified",
                          "written", "receipted", "unacked_not_receipted", "acks_waiting",
                          "frames_dropped"}) {
            reply.field(name, 0);
        }
    }
    return reply.field("store_mode", "real").end_object().str();
}
