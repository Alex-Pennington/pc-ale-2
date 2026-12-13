#include "handler.h"
#include "json.h"

#include <map>

std::string pcale::handle(const std::string& line) {
    std::map<std::string, std::string> request;
    pna::JsonWriter reply;
    reply.begin_object();
    if (!pna::parse_flat_object(line, request) || request["cmd"] != "status") {
        reply.field("ok", false).field("error", "not in PC-ALE");
    } else {
        // core-api.json requires the counters even without a message store.
        reply.field("ok", true)
             .field("station", "")
             .field("modem", "")
             .field("modem_ready", false)
             .field("sending", "")
             .field("emcon", true);
        for (auto name : {"queued", "sent", "acked", "failed", "received", "unacked",
                          "held", "cancelled", "overheard", "garbled", "unverified",
                          "written", "receipted", "unacked_not_receipted", "acks_waiting",
                          "frames_dropped"}) {
            reply.field(name, 0);
        }
    }
    return reply.field("store_mode", "real").end_object().str();
}
