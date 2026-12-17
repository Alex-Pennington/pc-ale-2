#include "spectrum.h"
#include "json.h"
#include "web_server.h"

#include <algorithm>
#include <cmath>
#include <cstring>
#include <poll.h>
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

namespace pcale {
using namespace std::chrono_literals;

Spectrum::~Spectrum() {
    {
        std::lock_guard lock(mutex_);
        stop_ = true;
    }
    wake_.notify_one();
    if (reader_.joinable()) reader_.join();
}

std::string Spectrum::latest(const std::string& path) {
    if (path.empty()) return R"({"ok":true,"status":"No link-socket configured"})";
    std::lock_guard lock(mutex_);
    until_ = Clock::now() + 3s;
    if (!reader_.joinable()) reader_ = std::thread(&Spectrum::run, this, path);
    wake_.notify_one();
    return reply_;
}

bool Spectrum::wanted() {
    std::lock_guard lock(mutex_);
    return !stop_ && Clock::now() < until_;
}

void Spectrum::publish(std::string reply) {
    std::lock_guard lock(mutex_);
    reply_ = std::move(reply);
}

void Spectrum::run(std::string path) {
    sockaddr_un addr{};
    addr.sun_family = AF_UNIX;
    if (path.size() >= sizeof addr.sun_path) {
        publish(R"({"ok":true,"status":"Invalid link-socket path"})");
        return;
    }
    std::memcpy(addr.sun_path, path.c_str(), path.size() + 1);
    for (;;) {
        std::unique_lock lock(mutex_);
        wake_.wait(lock, [&] { return stop_ || Clock::now() < until_; });
        if (stop_) return;
        lock.unlock();
        int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
        if (fd >= 0) {
            if (connect(fd, reinterpret_cast<sockaddr*>(&addr), sizeof addr) == 0)
                receive(fd);
            close(fd);
        }
        lock.lock();
        reply_ = Clock::now() < until_ ? R"({"ok":true,"status":"Scanner not answering spectrum request"})"
                                      : R"({"ok":true,"status":"Connecting to scanner"})";
        if (Clock::now() < until_) wake_.wait_for(lock, 1s, [&] { return stop_; });
    }
}

static bool valid_row(const pna::JsonValue& row) {
    using Type = pna::JsonValue::Type;
    auto number = [](const auto& v) { return v.type == Type::Number && std::isfinite(v.n); };
    for (auto name : {"window", "channel_hz", "at", "count", "hz_per_bin"})
        if (!row.get(name) || !number(*row.get(name))) return false;
    auto bins = row.get("bins");
    return row.get("channel") && row.get("channel")->type == Type::String &&
           row.get("unit") && row.get("unit")->s == "dBFS" &&
           row.get("count")->n == 1025 && row.get("hz_per_bin")->n == 3.90625 &&
           bins && bins->arr.size() == 1025 && std::all_of(bins->arr.begin(), bins->arr.end(), number);
}

void Spectrum::receive(int fd) {
    constexpr char command[] = "spectrum on\n";
    if (send(fd, command, sizeof command - 1, MSG_NOSIGNAL) != sizeof command - 1) return;
    pollfd input{fd, POLLIN, 0};
    std::string buffer;
    bool ready = false;
    auto deadline = Clock::now() + 2s;
    while (wanted()) {
        if (Clock::now() >= deadline) {
            if (!ready) return;
            // Silence between dwells is normal. Retire the last visit.
            publish(R"({"ok":true,"status":"Waiting for scanner spectrum rows"})");
            deadline = Clock::time_point::max();
        }
        int rc = poll(&input, 1, 100);
        if (rc < 0) return;
        if (!rc) continue;
        char chunk[8192];
        auto n = recv(fd, chunk, sizeof chunk, 0);
        if (n <= 0) return;
        buffer.append(chunk, n);
        size_t end;
        while ((end = buffer.find('\n')) != std::string::npos) {
            auto line = buffer.substr(0, end);
            buffer.erase(0, end + 1);
            pna::JsonValue value;
            if (!pna::web::valid_utf8(line) || !pna::parse_json(line, value)) continue;
            if (!ready) {
                if (!value.get("ok") || !value.get("ok")->b) return;
                ready = true;
                publish(R"({"ok":true,"status":"Waiting for scanner spectrum rows"})");
            } else if (auto row = value.get("spectrum"); row && valid_row(*row)) {
                publish(R"({"ok":true,"sequence":)" + std::to_string(++sequence_) +
                        R"(,"spectrum":)" + pna::json_text(*row) + "}");
                deadline = Clock::now() + 3s;
            }
        }
        if (buffer.size() > 65536) return;
    }
}
}
