#pragma once

#include <chrono>
#include <condition_variable>
#include <mutex>
#include <string>
#include <thread>

namespace pcale {
// One scanner reader per host. WebSocket requests renew a short lease and
// take a snapshot. No per-client queue or scanner I/O on the request path.
class Spectrum {
public:
    ~Spectrum();
    std::string latest(const std::string& path);

private:
    using Clock = std::chrono::steady_clock;
    void run(std::string path);
    void receive(int fd);
    bool wanted();
    void publish(std::string reply);

    std::mutex mutex_;
    std::condition_variable wake_;
    Clock::time_point until_{};
    bool stop_ = false;
    std::thread reader_;
    unsigned long long sequence_ = 0;
    std::string reply_ = R"({"ok":true,"status":"Connecting to scanner"})";
};
}
