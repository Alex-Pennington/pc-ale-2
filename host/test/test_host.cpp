#include "../handler.h"
#include "json.h"
#include "net.h"
#include "web_server.h"

#include <atomic>
#include <chrono>
#include <cstdint>
#include <cstring>
#include <ctime>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <future>
#include <sqlite3.h>
#include <iostream>
#include <iterator>
#include <netinet/in.h>
#include <stdexcept>
#include <sys/un.h>
#include <thread>
#include <vector>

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
    CHECK(status.at("store_mode").s == "real");
    CHECK(status.at("station").s == "TEST1");
    CHECK(!status.count("rid"));
    CHECK(status.at("ok").type == Type::Bool && status.at("ok").b);
    CHECK(status.at("modem_ready").type == Type::Bool && !status.at("modem_ready").b);
    CHECK(status.at("emcon").type == Type::Bool && status.at("emcon").b);
    CHECK(status.at("on_duty").type == Type::String && status.at("on_duty").s.empty());
    CHECK(status.at("net").s.empty() && status.at("next_net").type == Type::Null);
    // phoenix_nest_mars #66 (2026-12-15): status.cap became status.usage, counts only.
    CHECK(!status.count("cap"));
    for (auto field : {"usage", "link", "clock", "keying"}) CHECK(status.at(field).is_object());
    for (auto field : {"store_mode", "station", "modem", "sending"})
        CHECK(status.at(field).type == Type::String);
    for (auto field : {"queued", "sent", "delivered", "acked", "failed", "received", "unacked", "held",
                       "cancelled", "overheard", "garbled", "unverified", "written",
                       "receipted", "unacked_not_receipted", "acks_waiting", "frames_dropped"})
        CHECK(status.at(field).type == Type::Number && status.at(field).n == 0);

    // These entries in core-api.json specify only class. Check the fields
    // supplied by ale_api.cpp, settings.cpp and guide.cpp at the pinned revision.
    const auto setup = read(R"({"cmd":"setup_status"})");
    CHECK(setup.at("call").s == "TEST1");
    CHECK(setup.at("setup_needed").type == Type::Bool && !setup.at("setup_needed").b);
    CHECK(setup.at("next").type == Type::String);

    CHECK(read(R"({"cmd":"spectrum_latest"})").at("status").s == "No link-socket configured");
    CHECK(!dispatch(R"({"cmd":"spectrum on"})").at("ok").b);
    const auto scanner = read(R"({"cmd":"scanner_status"})");
    CHECK(!scanner.at("source").b && scanner.at("scanner").type == Type::Null);

    const auto settings = read(R"({"cmd":"settings_list"})");
    CHECK(settings.at("file").s == "operator-settings");
    CHECK(settings.at("records").is_array());
    CHECK(!settings.at("settings").arr.empty());
    for (const auto& row : settings.at("settings").arr)
        for (auto field : {"key", "group", "label", "type", "class", "gate", "applies"})
            CHECK(row.obj.at(field).type == Type::String);

    const auto keying = read(R"({"cmd":"keying_settings"})");
    CHECK(keying.at("file").type == Type::String && keying.at("keying").is_object());
    CHECK(keying.at("keying").obj.at("station").s == "TEST1");
    const auto raw = read(R"({"cmd":"rx_raw"})");
    CHECK(raw.at("text").type == Type::String && raw.at("text").s.empty());
    const auto log = read(R"({"cmd":"station_log"})");
    CHECK(log.at("entries").is_array() && log.at("entries").arr.empty());

    // No help unit or external runner in T0. Verify AleApi's own refusal.
    const auto ask = dispatch(R"({"cmd":"help_ask","question":"Test?","screen":"{}"})");
    CHECK(ask.at("ok").type == Type::Bool && !ask.at("ok").b);
    CHECK(ask.at("error").s.find("help-unit is not set") != std::string::npos);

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

    for (auto cmd : {"status", "emcon"}) {
        const auto request = std::string(R"({"cmd":")") + cmd + R"(","expect_store":")";
        for (auto expected : {"", "real"}) {
            const auto reply = dispatch(request + expected + R"("})");
            CHECK(reply.at("store_mode").s == "real" && !reply.count("store_mismatch"));
            CHECK(reply.at("ok").b);
        }
        const auto mismatch = dispatch(request + R"(training"})");
        CHECK(mismatch.at("ok").type == Type::Bool && !mismatch.at("ok").b);
        CHECK(mismatch.at("store_mismatch").type == Type::Bool && mismatch.at("store_mismatch").b);
        CHECK(mismatch.at("expected").s == "training" && mismatch.at("store_mode").s == "real");
        const auto invalid = dispatch(request + R"(other"})");
        CHECK(!invalid.at("ok").b && invalid.at("error").s == "expect_store is real or training");
        CHECK(invalid.at("store_mode").s == "real" && !invalid.count("store_mismatch"));
    }

}

template<class Dispatch>
void test_refused(Dispatch dispatch) {
    for (auto cmd : {"unknown", "voice_audio", "standing_prepare", "standing_off", "step",
                     "audio_status", "audio_set", "settings_reset", "amd_send", "standing_confirm", "standing_cancel",
                     "key_import", "key_open", "key_zeroize", "channel_put", "channel_remove",
                     "identity_set", "scanner_record", "scanner_trim", "scanner_plan", "capture_audio",
                     "tuner_channel", "tuner_recall", "tuner_antenna",
                     "tuner_set", "tuner_store", "tuner_pre_tx", "tuner_post_tx",
                     "key_prepare", "key_confirm", "key_cancel", "key_status", "steps",
                     "step_prepare", "step_confirm", "step_cancel", "guide_page_put",
                     "guide_page_reset", "settings_set", "setup_station"}) {
        const auto reply = dispatch(std::string(R"({"rid":"007","cmd":")") + cmd + R"("})");
        CHECK(reply.at("rid").type == Type::String && reply.at("rid").s == "007");
        CHECK(reply.at("ok").type == Type::Bool && !reply.at("ok").b);
        CHECK(reply.at("error").s == "not in PC-ALE");
        CHECK(reply.at("store_mode").s == "real");
    }
}

void test_station_reads(const std::filesystem::path& dir) {
    namespace fs = std::filesystem;
    const auto pattern = dir.string();
    // Entirely fake station, channel labels and heard data. No radio or real calls.
    const auto conf = dir / "station.conf";
    const auto plan = dir / "TEST1.channels";
    const auto db = dir / "fake.sqlite";
    std::ofstream(conf) << "station = TEST1\ndb-dir = " << pattern << "\ngale-dir = " << pattern
                        << "\nown-address = " << pattern << "/fake-own"
                        << "\nlqa-db = " << db.string() << "\nwords = " << pattern << "/fake-words"
                        << "\ncaptures = " << pattern << "/empty\n"
                        << "link-socket = " << pattern << "/missing.sock\nlink-poll-ms = 500\n";
    std::ofstream(dir / "fake-own") << "# Fake addresses for T0 only\nfake1\nFAKE2\n";
    fs::create_directory(dir / "empty");
    std::ofstream(plan) << "PNA CHANNEL PLAN 1\nFAKE-A|||TEST|fake\n";
    sqlite3* lqa = nullptr;
    CHECK(sqlite3_open(db.c_str(), &lqa) == SQLITE_OK);
    CHECK(sqlite3_exec(lqa, "CREATE TABLE transmissions(caller TEXT, khz REAL, start REAL, end REAL, sinad_mean REAL);"
                            "INSERT INTO transmissions VALUES('FAKE2', NULL, 1800000000, 1800000001, NULL);",
                       nullptr, nullptr, nullptr) == SQLITE_OK);
    CHECK(sqlite3_close(lqa) == SQLITE_OK);

    std::ofstream(conf, std::ios::app) << "emcon = off # explicit override\n";
    pcale::Host host(conf.string());
    CHECK(!host.emcon());
    auto read = [&](const std::string& cmd) {
        pna::JsonValue reply;
        CHECK(pna::parse_json(host.handle(R"({"cmd":")" + cmd + R"("})"), reply));
        CHECK(reply.obj.at("ok").type == Type::Bool && reply.obj.at("ok").b);
        return reply.obj;
    };
    for (auto cmd : {"channels_list", "channels_get_full"}) {
        const auto reply = read(cmd);
        CHECK(reply.at("record").obj.at("state").type == Type::String);
        CHECK(reply.at("channels").arr.size() == 1);
        const auto& row = reply.at("channels").arr.front().obj;
        CHECK(row.at("name").s == "FAKE-A" && row.at("held").b);
        CHECK(row.at("mode").type == Type::Null && row.at("use").s == "TEST");
        if (std::string(cmd) == "channels_get_full") CHECK(reply.at("note").type == Type::String);
    }
    std::ofstream(plan) << "PNA CHANNEL PLAN 1\nFAKE-B|||EDIT|fake\n";
    CHECK(read("channels_list").at("channels").arr.at(0).obj.at("name").s == "FAKE-A");
    // No controller table to reload, but the local file must be read again.
    CHECK(read("channels_reload").at("source").s == "plan file");
    const auto edited = read("channels_list");
    CHECK(edited.at("channels").arr.size() == 1);
    CHECK(edited.at("channels").arr.at(0).obj.at("name").s == "FAKE-B");

    const auto identity = read("identity_get");
    CHECK(identity.at("identities").is_array() && identity.at("station").s == "TEST1");
    const auto& addresses = identity.at("addresses").arr;
    CHECK(addresses.size() == 2 && addresses[0].s == "FAKE1" && addresses[1].s == "FAKE2");
    const auto scanner = read("scanner_status");
    CHECK(scanner.at("source").b && !scanner.at("reachable").b);
    CHECK(scanner.at("view").s == "no scanner" && scanner.at("scanner").type == Type::Null);
    const auto heard = read("heard_stations");
    CHECK(heard.at("available").b && heard.at("source").s == "lqa");
    CHECK(heard.at("stations").arr.size() == 1);
    const auto& row = heard.at("stations").arr.front().obj;
    CHECK(row.at("address").s == "FAKE2" && row.at("heard").n == 1);
    const auto words = read("word_feed");
    CHECK(!words.at("available").b && words.at("transmissions").is_array());
    CHECK(words.at("incoming").type == Type::Null && words.at("last_word").type == Type::Null);
    const auto rx = read("rx_log");
    CHECK(!rx.at("available").b && rx.at("lines").is_array());
    const auto receivers = read("receivers_status");
    CHECK(receivers.at("receivers").is_array() && receivers.at("receivers_why").type == Type::String);
    const auto captures = read("captures_list");
    CHECK(captures.at("available").b && captures.at("captures").is_array());
    const auto health = read("station_health");
    CHECK(health.at("clock").is_object() && health.at("radio").is_object());
    CHECK(health.at("sources").obj.at("words").s == pattern + "/fake-words");
    CHECK(health.at("sources").obj.at("health").s == pattern + "/health.json");
}

uint16_t listener_port(int fd) {
    sockaddr_in address{};
    socklen_t size = sizeof address;
    CHECK(getsockname(fd, reinterpret_cast<sockaddr*>(&address), &size) == 0);
    return ntohs(address.sin_port);
}

uint16_t free_port() {
    int fd = pna::tcp_listen_local(0);
    CHECK(fd >= 0);
    const auto port = listener_port(fd);
    pna::close_fd(fd);
    return port;
}

std::string read_text_frame(int fd) {
    std::string buf;
    auto receive = [&](size_t size) {
        while (buf.size() < size) CHECK(pna::read_some(fd, buf) > 0);
    };
    receive(2);
    CHECK(static_cast<unsigned char>(buf[0]) == 0x81);  // final text frame
    uint64_t length = static_cast<unsigned char>(buf[1]);
    CHECK(length <= 127);  // server frames are unmasked
    size_t header = 2;
    if (length >= 126) {
        header += length == 126 ? 2 : 8;
        receive(header);
        length = 0;
        for (size_t i = 2; i < header; ++i)
            length = (length << 8) | static_cast<unsigned char>(buf[i]);
    }
    CHECK(length <= pna::WebServer::kMaxMessage);
    receive(header + length);
    CHECK(buf.size() == header + length);
    return buf.substr(header);
}

int connect_ws(uint16_t port) {
    const std::string host = "Host: 127.0.0.1:" + std::to_string(port) + "\r\n";
    int fd = pna::tcp_connect("127.0.0.1", port, 500);
    CHECK(fd >= 0);
    CHECK(pna::send_all(fd, "GET /ws HTTP/1.1\r\n" + host +
        "Connection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\n"
        "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\r\n"));
    std::string response;
    while (response.find("\r\n\r\n") == std::string::npos)
        CHECK(pna::read_some(fd, response) > 0);
    CHECK(response.find("HTTP/1.1 101 ") == 0);
    return fd;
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

    fd = connect_ws(port);
    const std::string request = R"({"cmd":"status","rid":7})";
    CHECK(pna::send_all(fd, pna::web::make_client_frame(1, request)));
    const auto reply = read_text_frame(fd);
    CHECK(reply.size() >= 126 && reply.size() <= 65535);
    CHECK(reply.find(R"({"rid":7,"ok":true,)") == 0);
    CHECK(reply == pna::WebServer::dispatch(handle, request));
    // Check the wire text before a JSON parser can collapse duplicate fields.
    const auto mode = reply.find(R"("store_mode")");
    CHECK(mode != std::string::npos && mode == reply.rfind(R"("store_mode")"));

    // A long echoed request ID forces the 64-bit payload length.
    const auto large = R"({"cmd":"unknown","rid":")" + std::string(65536, 'x') + R"("})";
    CHECK(pna::send_all(fd, pna::web::make_client_frame(1, large)));
    const auto refusal = read_text_frame(fd);
    CHECK(refusal.size() > 65535);
    CHECK(refusal == pna::WebServer::dispatch(handle, large));
    pna::close_fd(fd);
}

constexpr auto scan_status = R"({"cmd":"scan_status"})";

struct FakeController {
    int listener = socket(AF_UNIX, SOCK_STREAM, 0);
    std::atomic<bool> done{false};
    std::thread worker;

    FakeController(const std::string& path, std::vector<std::string>& lines) {
        sockaddr_un addr{};
        addr.sun_family = AF_UNIX;
        CHECK(listener >= 0 && path.size() < sizeof addr.sun_path);
        std::memcpy(addr.sun_path, path.c_str(), path.size() + 1);
        CHECK(bind(listener, reinterpret_cast<sockaddr*>(&addr), sizeof addr) == 0);
        CHECK(listen(listener, 8) == 0);
        worker = std::thread([this, &lines] {
            while (!done) {
                if (pna::wait_readable(listener, 50) != 1) continue;
                int fd = accept(listener, nullptr, nullptr);
                if (fd < 0) continue;
                std::string buf;
                while (pna::read_some(fd, buf) > 0) {
                    size_t end;
                    while ((end = buf.find('\n')) != std::string::npos) {
                        lines.push_back(buf.substr(0, end));
                        buf.erase(0, end + 1);
                        const auto& line = lines.back();
                        std::string answer = R"({"ok":false})";
                        if (line == scan_status)
                            answer = R"({"ok":true,"receivers":[{"reachable":true,"scanner":{"plan":"T0-controller"}}]})";
                        else if (line == R"({"cmd":"status"})")
                            answer = R"({"ok":true,"ale":{"radio":"FAKE","service":"testsvc",)"
                                     R"("last":[{"role":"called","to":"FAKE99"},{"role":"called","to":"KEEP"}],)"
                                     R"("lqa":[{"service":"testsvc","channel":"TESTCH","to":"FAKE99"}]},)"
                                     R"("linked":[{"to":"FAKE99"},{"to":"KEEP"}]})";
                        else if (line.find(R"("cmd":"scan_hold")") != std::string::npos)
                            answer = R"({"ok":true,"order":"hold","window":1,"seconds":600})";
                        else if (line.find(R"("cmd":"scan_release")") != std::string::npos)
                            answer = R"({"ok":true,"order":"release"})";
                        else if (line.find(R"("cmd":"claim")") != std::string::npos)
                            answer = R"({"ok":true,"claim":"C-1","granted":true})";
                        else if (line.find(R"("cmd":"release")") != std::string::npos)
                            answer = R"({"ok":true,"released":true})";
                        pna::send_all(fd, answer + "\n");
                    }
                }
                if (!buf.empty()) lines.push_back(buf);
                pna::close_fd(fd);
            }
        });
    }

    ~FakeController() {
        done = true;
        worker.join();
        pna::close_fd(listener);
    }
};

void test_ask(const std::filesystem::path& dir) {
    int listener = pna::tcp_listen_local(0);
    CHECK(listener >= 0);
    const auto port = listener_port(listener);
    const auto conf = dir / "ask.conf";
    const auto path = (dir / "ask.sock").string();
    // Configure a controller without starting the independent scan poller.
    std::ofstream(conf) << "station = TEST1\ndb-dir = " << dir.string() << "\ngale-dir = " << dir.string()
                        << "\ncontroller-socket = " << path << "\nhelp-unit = alpha-01\nhelp-runner = 127.0.0.1:"
                        << port << "\nhelp-timeout-s = 1\n";
    std::vector<std::string> lines;
    {
        FakeController controller(path, lines);
        pcale::Host host(conf);
        CHECK(host.gale_key());
        auto ask = [&] {
            pna::JsonValue reply;
            CHECK(pna::parse_json(host.handle(
                R"({"cmd":"help_ask","question":"Why 7.125 MHz for K1ABC?","screen":"{\"id\":\"main\",\"lines\":[\"Idle\"],\"elements\":[]}"})"),
                reply));
            CHECK(reply.obj.at("ok").b);
            return reply.obj;
        };

        auto pending = std::async(std::launch::async, ask);
        CHECK(pna::wait_readable(listener, 1500) == 1);
        int client = accept(listener, nullptr, nullptr);
        CHECK(client >= 0);
        pna::close_fd(listener);
        std::string request;
        while (request.find("\r\n\r\n") == std::string::npos) CHECK(pna::read_some(client, request) > 0);
        CHECK(request.rfind("POST /ask HTTP/1.1\r\n", 0) == 0);
        const auto start = request.find("\r\n\r\n") + 4;
        const std::string header = "Content-Length: ";
        const auto pos = request.find(header);
        CHECK(pos < start);
        const auto length = std::stoul(request.substr(pos + header.size()));
        while (request.size() < start + length) CHECK(pna::read_some(client, request) > 0);
        const auto body = request.substr(start);
        const std::string answer =
            R"({"version":"1","question_id":"q-1","status":"answered","thread":"topic-1",)"
            R"("lines":["Check the plan. [Guide p. 2]","Check the state. [Guide p. 3]"]})";
        CHECK(pna::send_all(client, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " +
                                    std::to_string(answer.size()) + "\r\nConnection: close\r\n\r\n" + answer));
        pna::close_fd(client);
        const auto reply = pending.get();
        CHECK(reply.at("status").s == "answered");
        CHECK(reply.at("thread").s == "topic-1");
        const auto& cited = reply.at("lines").arr;
        CHECK(cited.size() == 2 && cited[0].s == "Check the plan. [Guide p. 2]" &&
              cited[1].s == "Check the state. [Guide p. 3]");
        pna::JsonValue posted;
        CHECK(pna::parse_json(body, posted));
        CHECK(posted.obj.at("unit").s == "alpha-01");
        CHECK(posted.obj.at("question").s == "Why [x] for [x]?");
        CHECK(body.find("7.125") == std::string::npos && body.find("K1ABC") == std::string::npos);
        std::cout << "Fake runner received " << body << '\n';

        const auto before = std::chrono::steady_clock::now();
        const auto down = ask();
        CHECK(std::chrono::steady_clock::now() - before < std::chrono::seconds(1));
        CHECK(down.at("status").s == "not-reachable");
        CHECK(down.at("lines").is_array() && down.at("lines").arr.empty());
    }
    CHECK(lines.empty());
}

void test_controller(const std::filesystem::path& dir, const std::string& root) {
    const auto conf = dir / "controller.conf";
    const auto socket_path = (dir / "ctrl.sock").string();
    std::ofstream(conf) << "station = TEST1\ndb-dir = " << dir.string() << "\ngale-dir = " << dir.string()
                        << "\nlink = controller\nlink-poll-ms = 200\nlink-socket = " << dir.string() << "/unused.sock\n";
    std::string startup_error;
    try {
        pcale::Host missing(conf.string());
    } catch (const std::runtime_error& e) {
        startup_error = e.what();
    }
    CHECK(startup_error.find("link = controller requires controller-socket") != std::string::npos);
    std::ofstream(conf, std::ios::app) << "controller-socket = " << socket_path << "\n";
    std::vector<std::string> lines;
    {
        FakeController controller(socket_path, lines);
        pcale::Host host(conf.string());
        const auto port = free_port();
        pna::WebServer server(port, root, [&host](const std::string& line) { return host.handle(line); });
        CHECK(server.start());
        std::this_thread::sleep_for(std::chrono::seconds(1));
        int fd = connect_ws(port);
        auto request = [&](const std::string& cmd, const std::string& extra = "") {
            CHECK(pna::send_all(fd, pna::web::make_client_frame(1, R"({"cmd":")" + cmd + R"(")" + extra + "}")));
            pna::JsonValue reply;
            CHECK(pna::parse_json(read_text_frame(fd), reply));
            CHECK(reply.obj.at("ok").type == Type::Bool);
            return reply.obj;
        };
        const auto status = request("scanner_status");
        // source is a boolean. Only the fake controller knows this plan.
        CHECK(status.at("ok").b && status.at("source").b && status.at("reachable").b);
        CHECK(status.at("scanner").obj.at("plan").s == "T0-controller");
        for (auto cmd : {"scanner_record", "scanner_trim", "scanner_plan", "identity_set"}) {
            const auto reply = request(cmd);
            CHECK(!reply.at("ok").b && reply.at("error").s == "not in PC-ALE");
        }
        // Hold and release go to the controller; neither transmits (#4).
        const auto hold = request("scanner_hold", R"(,"window":1,"seconds":600)");
        CHECK(hold.at("ok").b);
        const auto release = request("scanner_release");
        CHECK(release.at("ok").b);
        pna::close_fd(fd);
    }
    CHECK(lines.size() >= 4);
    int holds = 0, releases = 0;
    for (const auto& line : lines) {
        std::cout << "Fake controller received " << line << '\n';
        if (line.find(R"("cmd":"scan_hold")") != std::string::npos) ++holds;
        else if (line.find(R"("cmd":"scan_release")") != std::string::npos) ++releases;
        else CHECK(line == scan_status);
    }
    CHECK(holds == 1 && releases == 1);
}

void test_exclusions(const std::filesystem::path& dir) {
    namespace fs = std::filesystem;
    const auto conf = dir / "filter.conf";
    const auto list = dir / "exclude.txt";
    std::ofstream(conf) << "station = TEST1\ndb-dir = " << dir.string()
                        << "\ngale-dir = " << dir.string() << "\nwords = " << (dir / "feed").string()
                        << "\nown-address = " << (dir / "own").string()
                        << "\nlink-socket = " << (dir / "absent.sock").string()
                        << "\nexclude-addresses = " << list << " # quoted path\n";
    std::ofstream(dir / "own") << "DEST99\n";
    std::ofstream log(dir / "feed");
    auto word = [&](std::time_t t, const char* type, const char* chars) {
        log << R"({"unix":)" << t << R"(,"khz":10000,"type":")" << type << R"(","chars":")"
            << chars << R"(","word":"abcd12","sinad":10})" << '\n';
    };
    const auto now = std::time(nullptr);
    word(now - 30, "TIS", "KEE");
    word(now - 29, "DATA", "P@@");
    word(now - 20, "TIS", "FAK");
    word(now - 19, "DATA", "E99");
    word(now - 5, "TO", "DES");
    word(now - 4, "DATA", "T99");
    word(now - 3, "TIS", "SRC");
    word(now - 2, "DATA", "99@");
    log.close();

    pcale::Host host(conf.string());
    auto read = [&](const std::string& cmd) {
        pna::JsonValue reply;
        CHECK(pna::parse_json(host.handle(R"({"cmd":")" + cmd + R"("})"), reply));
        CHECK(reply.obj.at("ok").b);
        return reply.obj;
    };
    const auto original = read("word_feed");
    CHECK(original.at("transmissions").arr.size() == 3);
    CHECK(original.at("incoming").obj.at("caller").s == "SRC99");
    CHECK(read("heard_stations").at("stations").arr.size() == 3);
    CHECK(read("scanner_status").at("incoming").obj.at("caller").s == "SRC99");

    std::ofstream(list) << "# test only\n  fake99 \t# caller\r\n\nDEST99\n";
    auto stamp = fs::last_write_time(list);
    const auto stations = read("heard_stations").at("stations").arr;
    CHECK(stations.size() == 2 && stations[0].obj.at("address").s == "SRC99");
    const auto filtered = read("word_feed");
    CHECK(filtered.at("incoming").type == Type::Null);
    CHECK(filtered.at("last_word").type == Type::Null);
    CHECK(filtered.at("transmissions").arr.size() == 1);
    CHECK(pna::json_text(filtered.at("transmissions").arr.front()) ==
          pna::json_text(original.at("transmissions").arr.back()));
    CHECK(read("scanner_status").at("incoming").type == Type::Null);

    std::ofstream(list) << "SRC99\n";
    fs::last_write_time(list, stamp + std::chrono::seconds(2));
    CHECK(read("word_feed").at("transmissions").arr.size() == 2);
    CHECK(read("word_feed").at("incoming").type == Type::Null);
    CHECK(read("scanner_status").at("incoming").type == Type::Null);
    std::ofstream(list) << "FAKE99\n";
    fs::last_write_time(list, stamp + std::chrono::seconds(3));
    CHECK(read("word_feed").at("last_word").is_object());
    CHECK(read("scanner_status").at("incoming").obj.at("caller").s == "SRC99");
    std::ofstream(list) << "";
    fs::last_write_time(list, stamp + std::chrono::seconds(4));
    CHECK(read("word_feed").at("transmissions").arr.size() == 3);
    CHECK(read("scanner_status").at("incoming").obj.at("caller").s == "SRC99");
}

void test_calls(const std::filesystem::path& dir) {
    // Separate socket from the scanner so even an extra read fails the test.
    const auto path = (dir / "calls.sock").string();
    const auto conf = dir / "calls.conf";
    const auto list = dir / "calls.exclude";
    std::ofstream(list) << "TESTADDR\nFAKE99\n";
    std::ofstream(conf) << "station = TEST1\ndb-dir = " << dir.string()
                        << "\ncontroller-socket = " << path << "\nexclude-addresses = " << list.string() << "\n";
    std::ofstream(dir / "TEST1.channels") << "PNA CHANNEL PLAN 1\nTESTCH|||TEST|fake|||testsvc|TESTCH\n";
    std::vector<std::string> lines;
    {
        FakeController controller(path, lines);
        pcale::Host host(conf.string());
        auto send = [&](const std::string& request) {
            pna::JsonValue reply;
            CHECK(pna::parse_json(pna::WebServer::dispatch(
                [&](const std::string& line) { return host.handle(line); }, request), reply));
            return reply.obj;
        };
        const std::string prepare = R"({"cmd":"ale_call_prepare","service":"testsvc","to":"TESTADDR","channel":"TESTCH")";
        const auto plain = prepare + "}";
        const auto with_amd = prepare + R"(,"amd":"PCALE TEST"})";
        CHECK(send(R"({"cmd":"emcon"})").at("emcon").b);
        CHECK(!send(with_amd).at("ok").b);
        CHECK(!send(R"({"cmd":"emcon","on":"off"})").at("emcon").b);
        test_refused(send);
        // The tuner calls #4 admits reach the core. No tuner-socket here: status says not fitted,
        // and an order is refused by the core, never by the host.
        const auto tuner = send(R"({"cmd":"tuner_status"})");
        CHECK(tuner.at("ok").b && !tuner.at("fitted").b);
        for (auto cmd : {"tuner_bypass", "tuner_tune"}) {
            const auto order = send(std::string(R"({"cmd":")") + cmd + R"("})");
            CHECK(!order.at("ok").b && order.at("error").s != "not in PC-ALE");
        }
        const auto invalid = send(prepare + R"(,"amd":"lowercase"})");
        CHECK(!invalid.at("ok").b && invalid.at("error").s.find("amd") != std::string::npos);
        const auto id = send(with_amd).at("prepare_id").s;
        CHECK(send(R"({"cmd":"ale_call_cancel","prepare_id":")" + id + R"("})").at("dropped").b);
        for (const auto& request : {plain, with_amd}) {
            const auto prepared = send(request);
            CHECK(prepared.at("ok").b);
            const auto confirm = R"({"cmd":"ale_call_confirm","prepare_id":")" + prepared.at("prepare_id").s + R"(")";
            std::this_thread::sleep_for(std::chrono::milliseconds(550));
            CHECK(!send(confirm + "}").at("ok").b);
            CHECK(!send(confirm + R"(,"confirm":"N"})").at("ok").b);
            const auto yes = confirm + R"(,"confirm":"Y"})";
            CHECK(send(R"({"cmd":"emcon","on":"on"})").at("emcon").b);
            CHECK(!send(yes).at("ok").b);
            CHECK(!send(R"({"cmd":"emcon","on":"off"})").at("emcon").b);
            CHECK(send(yes).at("claim").s == "C-1");
            const auto calls = send(R"({"cmd":"ale_calls"})");
            if (request == plain) {
                CHECK(calls.at("calls").arr.empty());
                CHECK(calls.at("linked").arr.size() == 1 && calls.at("linked").arr[0].obj.at("to").s == "KEEP");
                CHECK(calls.at("answers").arr.size() == 1 && calls.at("answers").arr[0].obj.at("from").s == "KEEP");
                CHECK(calls.at("ale").obj.at("lqa").arr.empty());
                std::filesystem::remove(list);
            } else {
                CHECK(calls.at("calls").arr.at(0).obj.at("claim").s == "C-1");
                CHECK(calls.at("linked").arr.size() == 2 && calls.at("answers").arr.size() == 2);
                CHECK(calls.at("ale").obj.at("lqa").arr.size() == 1);
            }
            CHECK(send(R"({"cmd":"ale_call_release","claim":"C-1"})").at("released").b);
        }
    }
    for (const auto& line : lines) std::cout << "Fake controller received " << line << '\n';
    const std::string status = R"({"cmd":"status"})";
    const std::string release = R"({"cmd":"release","claim":"C-1"})";
    const std::string claim = R"({"cmd":"claim","owner":"core","service":"testsvc","kind":"operator",)"
                              R"("to":"TESTADDR","channel":"TESTCH","confirmed":true)";
    const std::vector<std::string> expected = {
        status,  // cancelled preparation
        status, claim + "}", status, release,
        status, claim + R"(,"amd":"PCALE TEST"})", status, release
    };
    CHECK(lines == expected);
}

void test_spectrum(const std::string& path) {
    int listener = socket(AF_UNIX, SOCK_STREAM, 0);
    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    CHECK(listener >= 0 && path.size() < sizeof addr.sun_path);
    std::memcpy(addr.sun_path, path.c_str(), path.size() + 1);
    CHECK(bind(listener, reinterpret_cast<sockaddr*>(&addr), sizeof addr) == 0);
    CHECK(listen(listener, 4) == 0);
    // Keep the regular link monitor on a separate controller socket.
    const auto dir = std::filesystem::path(path).parent_path();
    const auto conf = dir / "spectrum.conf";
    auto configure = [&](const char* value) {
        std::ofstream(conf) << "station = TEST1\ndb-dir = " << dir.string()
                            << "\nlink = controller\ncontroller-socket = " << path << ".ctl"
                            << "\nlink-socket = " << path << "\nspectrum = " << value << "\n";
    };
    configure("invalid");
    std::string startup_error;
    try {
        pcale::Host bad(conf.string());
    } catch (const std::runtime_error& error) {
        startup_error = error.what();
    }
    CHECK(startup_error.find("expected spectrum") != std::string::npos);

    const auto request = R"({"cmd":"spectrum_latest"})";
    configure("off # save CPU");
    {
        pcale::Host off(conf.string());
        for (int i = 0; i < 2; ++i) {
            pna::JsonValue reply;
            CHECK(pna::parse_json(off.handle(request), reply));
            CHECK(reply.obj.at("ok").b && reply.obj.at("disabled").b);
            CHECK(reply.obj.at("status").s == "Waterfall off in station settings");
            CHECK(!reply.obj.count("spectrum"));
        }
        CHECK(pna::wait_readable(listener, 100) == 0);
    }

    configure("on");
    pcale::Host host(conf.string());
    CHECK(pna::wait_readable(listener, 20) == 0);
    host.handle(request);
    CHECK(pna::wait_readable(listener, 1000) == 1);
    int fd = accept(listener, nullptr, nullptr);
    std::string command;
    CHECK(pna::read_some(fd, command) > 0 && command == "spectrum on\n");
    std::string row = R"({"spectrum":{"channel":"TEST","window":1,"channel_hz":0,"at":1,"unit":"dBFS","count":1025,"hz_per_bin":3.90625,"bins":[0)";
    for (int i = 0; i < 1024; ++i) row += ",-91.2";
    row += "]}}\n";
    std::string data = "{\"ok\":true}\n{\"spectrum\":{}}\n" + row + row;
    CHECK(send(fd, data.data(), data.size(), MSG_NOSIGNAL) == (ssize_t)data.size());
    auto await_reply = [&](const std::string& part) {
        for (int i = 0; i < 200; ++i) {
            auto reply = host.handle(request);
            if (reply.find(part) != std::string::npos) return reply;
            std::this_thread::sleep_for(std::chrono::milliseconds(10));
        }
        throw std::runtime_error("missing spectrum response " + part);
    };
    pna::JsonValue result;
    CHECK(pna::parse_json(await_reply("\"sequence\":2"), result));
    CHECK(result.obj.at("spectrum").obj.at("bins").arr.size() == 1025);
    CHECK(pna::wait_readable(listener, 20) == 0);
    // Stop polling. The reader must disconnect even if the scanner stays silent.
    CHECK(pna::wait_readable(fd, 4000) == 1);
    CHECK(pna::read_some(fd, command) == 0);
    pna::close_fd(fd);
    pna::close_fd(listener);
    await_reply("Scanner not answering");
}

void test_stations(const std::string& root) {
    namespace fs = std::filesystem;
    std::string pattern = (fs::temp_directory_path() / "ale-XXXXXX").string();
    CHECK(mkdtemp(pattern.data()));
    const fs::path dir(pattern);
    struct Cleanup {
        fs::path dir;
        ~Cleanup() { std::error_code ec; fs::remove_all(dir, ec); }
    } cleanup{dir};

    test_spectrum((dir / "s").string());
    test_station_reads(dir);
    test_exclusions(dir);
    test_controller(dir, root);
    test_calls(dir);
    test_ask(dir);
}
}

int main(int argc, char** argv) try {
    CHECK(argc == 3);
    test_stations(argv[1]);
    pcale::Host host(argv[2]);
    auto handle = [&host](const std::string& line) { return host.handle(line); };
    test_commands(handle);
    test_server(argv[1], handle);
} catch (const std::exception& e) {
    std::cerr << "Host test failed: " << e.what() << '\n';
    return 1;
}
