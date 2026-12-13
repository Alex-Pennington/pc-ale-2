#include "handler.h"
#include "ale_api.h"
#include "config.h"
#include "frame.h"
#include "guide.h"
#include "json.h"

#include <map>
#include <stdexcept>
#include <vector>

pcale::Host::Host(const std::string& path) {
    std::vector<std::string> args;
    std::string error;
    if (!pna::read_config(path, &args, &error))
        throw std::runtime_error("Invalid station file: " + error);
    if (args.size() != 2 || args[0] != "--station" ||
        !pna::valid_station(args[1]) || pna::is_broadcast(args[1]))
        throw std::runtime_error("Invalid station file " + path + ": expected station = CALL");
    call_ = args[1];
}

std::string pcale::Host::handle(const std::string& line) {
    std::map<std::string, std::string> request;
    const auto cmd = pna::parse_flat_object(line, request) ? request["cmd"] : "";

    // Both library dispatchers also accept writes. Admit only these reads.
    if (cmd == "setup_status" || cmd == "settings_list")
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
