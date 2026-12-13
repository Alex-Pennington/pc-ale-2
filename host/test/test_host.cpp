#include "../handler.h"
#include "json.h"
#include "net.h"
#include "web_server.h"

#include <fstream>
#include <iostream>
#include <iterator>
#include <netinet/in.h>
#include <stdexcept>

#define CHECK(expr) do { if (!(expr)) throw std::runtime_error(#expr); } while (false)

namespace {
using Type = pna::JsonValue::Type;

void test_commands(const pna::WebServer::Handler& handle) {
    auto dispatch = [&](const std::string& request) {
        pna::JsonValue reply;
        CHECK(pna::parse_json(pna::WebServer::dispatch(handle, request), reply));
        CHECK(reply.is_object());
        return reply.obj;
    };
    auto read = [&](const std::string& request) {
        auto reply = dispatch(request);
        CHECK(reply.at("ok").type == Type::Bool && reply.at("ok").b);
        return reply;
    };

    // Required fields in gale-web/src/core/core-api.json, status.reply.
    const auto status = dispatch(R"({"cmd":"status"})");
    CHECK(status.at("station").s == "TEST1");
    CHECK(!status.count("rid"));
    CHECK(status.at("ok").type == Type::Bool && status.at("ok").b);
    CHECK(status.at("modem_ready").type == Type::Bool && !status.at("modem_ready").b);
    CHECK(status.at("emcon").type == Type::Bool);
    for (auto field : {"store_mode", "station", "modem", "sending"})
        CHECK(status.at(field).type == Type::String);
    for (auto field : {"queued", "sent", "acked", "failed", "received", "unacked", "held",
                       "cancelled", "overheard", "garbled", "unverified", "written",
                       "receipted", "unacked_not_receipted", "acks_waiting", "frames_dropped"})
        CHECK(status.at(field).type == Type::Number && status.at(field).n == 0);

    // These entries in core-api.json specify only class. Check the fields
    // supplied by ale_api.cpp, settings.cpp and guide.cpp at the pinned revision.
    const auto setup = read(R"({"cmd":"setup_status"})");
    CHECK(setup.at("call").s == "TEST1");
    CHECK(setup.at("setup_needed").type == Type::Bool && !setup.at("setup_needed").b);
    CHECK(setup.at("next").type == Type::String);

    const auto settings = read(R"({"cmd":"settings_list"})");
    CHECK(settings.at("file").s == "operator-settings");
    CHECK(settings.at("records").is_array());
    CHECK(!settings.at("settings").arr.empty());
    for (const auto& row : settings.at("settings").arr)
        for (auto field : {"key", "group", "label", "type", "class", "gate", "applies"})
            CHECK(row.obj.at(field).type == Type::String);

    const auto guide = read(R"({"cmd":"guide_list"})");
    CHECK(guide.at("training").type == Type::Bool);
    CHECK(!guide.at("pages").arr.empty());
    for (const auto& page : guide.at("pages").arr) {
        CHECK(page.obj.at("screens").is_array());
        for (auto field : {"id", "title", "kind", "origin"})
            CHECK(page.obj.at(field).type == Type::String);
    }
    for (auto request : {R"({"cmd":"guide_get","id":"MAIN"})",
                         R"({"cmd":"guide_help","screen":"MAIN"})"}) {
        const auto reply = read(request);
        CHECK(reply.at("asked").s == "MAIN" && reply.at("found").b);
        CHECK(reply.at("training").type == Type::Bool);
        const auto& page = reply.at("page").obj;
        CHECK(page.at("id").s == "MAIN");
        for (auto field : {"title", "kind", "help", "text", "example", "origin"})
            CHECK(page.at(field).type == Type::String);
        for (auto field : {"screens", "keys", "see", "lines"})
            CHECK(page.at(field).is_array());
    }
    const auto page = read(R"({"cmd":"guide_page_get","id":"MAIN"})");
    CHECK(page.at("id").s == "MAIN" && page.at("origin").s == "built in");
    CHECK(!page.at("text").s.empty());

    const auto start = read(R"({"cmd":"guide_start"})");
    CHECK(start.at("training").type == Type::Bool);
    CHECK(start.at("done").n == 1 && start.at("steps").arr.at(0).obj.at("done").b);
    CHECK(start.at("of").n == start.at("steps").arr.size());
    CHECK(start.at("next").type == Type::String && start.at("next_title").type == Type::String);
    CHECK(start.at("page").obj.at("id").s == "START");

    for (auto cmd : {"unknown", "ale_call_prepare", "scanner_status", "guide_page_put",
                     "guide_page_reset", "settings_set", "setup_station"}) {
        const auto reply = dispatch(std::string(R"({"rid":"007","cmd":")") + cmd + R"("})");
        CHECK(reply.at("rid").type == Type::String && reply.at("rid").s == "007");
        CHECK(reply.at("ok").type == Type::Bool && !reply.at("ok").b);
        CHECK(reply.at("error").s == "not in PC-ALE");
    }
}

uint16_t free_port() {
    int fd = pna::tcp_listen_local(0);
    CHECK(fd >= 0);
    sockaddr_in address{};
    socklen_t size = sizeof address;
    CHECK(getsockname(fd, reinterpret_cast<sockaddr*>(&address), &size) == 0);
    pna::close_fd(fd);
    return ntohs(address.sin_port);
}

void test_server(const std::string& root, const pna::WebServer::Handler& handle) {
    const auto port = free_port();
    pna::WebServer server(port, root, handle);
    CHECK(server.start());
    // A wildcard listener would also accept this second loopback address.
    CHECK(pna::tcp_connect("127.0.0.2", port, 500) < 0);
    int fd = pna::tcp_connect("127.0.0.1", port, 500);
    CHECK(fd >= 0);
    const std::string host = "Host: 127.0.0.1:" + std::to_string(port) + "\r\n";
    CHECK(pna::send_all(fd, "GET / HTTP/1.1\r\n" + host + "\r\n"));
    std::string response;
    while (pna::read_some(fd, response) > 0) {}
    pna::close_fd(fd);
    std::ifstream file(root + "/index.html", std::ios::binary);
    CHECK(file.good());
    const std::string index(std::istreambuf_iterator<char>(file), {});
    CHECK(response.find("HTTP/1.1 200 ") == 0);
    CHECK(response.substr(response.find("\r\n\r\n") + 4) == index);

    fd = pna::tcp_connect("127.0.0.1", port, 500);
    CHECK(fd >= 0);
    CHECK(pna::send_all(fd, "GET /ws HTTP/1.1\r\n" + host +
        "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n"
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"));
    response.clear();
    while (response.find("\r\n\r\n") == std::string::npos)
        CHECK(pna::read_some(fd, response) > 0);
    CHECK(response.find("HTTP/1.1 101 ") == 0);
    const std::string request = R"({"cmd":"status","rid":7})";
    CHECK(pna::send_all(fd, pna::web::make_client_frame(1, request)));
    const auto reply = pna::WebServer::dispatch(handle, request);
    CHECK(reply.find(R"({"rid":7,"ok":true,)") == 0);
    const auto expected = pna::web::make_frame(1, reply);
    response.clear();
    while (response.size() < expected.size()) CHECK(pna::read_some(fd, response) > 0);
    CHECK(response == expected);
    pna::close_fd(fd);
}
}

int main(int argc, char** argv) try {
    CHECK(argc == 3);
    pcale::Host host(argv[2]);
    auto handle = [&host](const std::string& line) { return host.handle(line); };
    test_commands(handle);
    test_server(argv[1], handle);
} catch (const std::exception& e) {
    std::cerr << "Host test failed: " << e.what() << '\n';
    return 1;
}
