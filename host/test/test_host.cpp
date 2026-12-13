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

pna::JsonValue dispatch(const std::string& request) {
    pna::JsonValue reply;
    CHECK(pna::parse_json(pna::WebServer::dispatch(pcale::handle, request), reply));
    CHECK(reply.is_object());
    return reply;
}

void test_commands() {
    // Required fields in gale-web/src/core/core-api.json, status.reply.
    const auto status = dispatch(R"({"cmd":"status"})").obj;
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

    for (auto cmd : {"unknown", "ale_call_prepare"}) {
        const auto reply = dispatch(std::string(R"({"rid":"007","cmd":")") + cmd + R"("})").obj;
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

void test_server(const std::string& root) {
    const auto port = free_port();
    pna::WebServer server(port, root, pcale::handle);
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
    const auto reply = pna::WebServer::dispatch(pcale::handle, request);
    CHECK(reply.find(R"({"rid":7,"ok":true,)") == 0);
    const auto expected = pna::web::make_frame(1, reply);
    response.clear();
    while (response.size() < expected.size()) CHECK(pna::read_some(fd, response) > 0);
    CHECK(response == expected);
    pna::close_fd(fd);
}
}

int main(int argc, char** argv) try {
    CHECK(argc == 2);
    test_commands();
    test_server(argv[1]);
} catch (const std::exception& e) {
    std::cerr << "Host test failed: " << e.what() << '\n';
    return 1;
}
