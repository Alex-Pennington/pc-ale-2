#include "handler.h"
#include "web_server.h"

#include <charconv>
#include <csignal>
#include <iostream>
#include <pthread.h>
#include <string_view>

namespace {
int usage() {
    std::cerr << "Usage: pcale-host --station FILE [--port 1-65535] [--screen-dir PATH]\n";
    return 2;
}
}

int main(int argc, char** argv) try {
    std::string station;
    uint16_t port = 4101;
    std::string root = DEFAULT_SCREEN_DIR;
    for (int i = 1; i < argc; ++i) {
        std::string_view option(argv[i]);
        if (++i == argc) return usage();
        if (option == "--port") {
            std::string_view value(argv[i]);
            const char* end = value.data() + value.size();
            auto result = std::from_chars(value.data(), end, port);
            if (result.ec != std::errc{} || result.ptr != end || !port) return usage();
        } else if (option == "--station") {
            station = argv[i];
        } else if (option == "--screen-dir") {
            root = argv[i];
        } else {
            return usage();
        }
    }

    if (station.empty()) return usage();

    // Block before the link monitor and WebServer start threads so sigwait can shut them down cleanly.
    sigset_t signals;
    sigemptyset(&signals);
    sigaddset(&signals, SIGINT);
    sigaddset(&signals, SIGTERM);
    if (pthread_sigmask(SIG_BLOCK, &signals, nullptr) != 0) {
        std::cerr << "Cannot block shutdown signals\n";
        return 1;
    }

    pcale::Host host(station);
    pna::WebServer web(port, root, [&host](const std::string& line) { return host.handle(line); });
    if (!web.root_ok()) {
        std::cerr << "Invalid screen directory: " << root << '\n';
        return 1;
    }
    if (!web.start()) {
        std::cerr << "Cannot listen on 127.0.0.1:" << port << '\n';
        return 1;
    }
    int signal;
    return sigwait(&signals, &signal) == 0 ? 0 : 1;
} catch (const std::exception& e) {
    std::cerr << e.what() << '\n';
    return 1;
}
