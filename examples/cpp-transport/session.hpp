#include <cstdint>
#include <string>
#include <vector>

enum class ConnState {
    Disconnected,
    Handshaking,
    Open,
    HalfClosed,
    Faulted
};

struct PacketFrame {
    uint32_t seq;
    bool syn;
    bool ack;
    bool fin;
    uint16_t payload_bytes;
};

class TransportSession {
public:
    ConnState state() const { return state_; }
    uint32_t tx_count() const { return tx_count_; }

    ConnState on_connect_request(bool tls_ready) {
        if (state_ != ConnState::Disconnected) {
            return state_;
        }
        if (!tls_ready) {
            state_ = ConnState::Faulted;
            last_error_ = "tls_context_uninitialized";
            return state_;
        }
        state_ = ConnState::Handshaking;
        return state_;
    }

    ConnState on_frame(const PacketFrame& frame) {
        if (state_ == ConnState::Handshaking) {
            if (frame.syn && frame.ack) {
                state_ = ConnState::Open;
            } else {
                state_ = ConnState::Faulted;
                last_error_ = "unexpected_handshake_frame";
            }
            return state_;
        }
        if (state_ == ConnState::Open) {
            if (frame.fin) {
                state_ = ConnState::HalfClosed;
                return state_;
            }
            if (frame.payload_bytes > 1400) {
                state_ = ConnState::Faulted;
                last_error_ = "mtu_exceeded";
                return state_;
            }
            tx_count_ += 1;
            rx_bytes_.push_back(frame.payload_bytes);
            return state_;
        }
        if (state_ == ConnState::HalfClosed && frame.ack) {
            state_ = ConnState::Disconnected;
        }
        return state_;
    }

private:
    ConnState state_ = ConnState::Disconnected;
    uint32_t tx_count_ = 0;
    std::string last_error_;
    std::vector<uint16_t> rx_bytes_;
};
