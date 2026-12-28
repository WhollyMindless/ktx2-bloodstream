#include "basisu_transcoder.h"
#include <cstdint>
#include <cstddef>

static bool g_inited = false;

static void ensure_init() {
    if (!g_inited) {
        basist::basisu_transcoder_init();
        g_inited = true;
    }
}

static void level_dims(const basist::ktx2_transcoder& tc, uint32_t level,
                       uint32_t& w, uint32_t& h) {
    w = tc.get_width() >> level;
    h = tc.get_height() >> level;
    if (w == 0) { w = 1; }
    if (h == 0) { h = 1; }
}

extern "C" {

uint32_t ktx2tc_size_fmt(const uint8_t* data, size_t data_size,
                         uint32_t level, uint32_t target_fmt) {
    if (data == nullptr) {
        return 0;
    }
    ensure_init();
    basist::ktx2_transcoder tc;
    if (!tc.init(data, (uint32_t)data_size)) {
        return 0;
    }
    if (level >= tc.get_levels()) {
        return 0;
    }
    uint32_t w, h;
    level_dims(tc, level, w, h);
    return basist::basis_compute_transcoded_image_size_in_bytes(
        (basist::transcoder_texture_format)target_fmt, w, h);
}

int ktx2tc_transcode_fmt(const uint8_t* data, size_t data_size,
                         uint32_t level, uint32_t target_fmt,
                         uint8_t* out, size_t out_cap) {
    if (data == nullptr || out == nullptr) {
        return 0;
    }
    ensure_init();
    basist::ktx2_transcoder tc;
    if (!tc.init(data, (uint32_t)data_size)) {
        return 0;
    }
    if (!tc.start_transcoding()) {
        return 0;
    }
    if (level >= tc.get_levels()) {
        return 0;
    }
    uint32_t w, h;
    level_dims(tc, level, w, h);
    auto fmt = (basist::transcoder_texture_format)target_fmt;
    uint32_t total = basist::basis_compute_transcoded_image_size_in_bytes(fmt, w, h);
    uint32_t bpb = basist::basis_get_bytes_per_block_or_pixel(fmt);
    if (total == 0 || bpb == 0) {
        return 0;
    }
    uint32_t units = total / bpb;
    if (out_cap < (size_t)total) {
        return 0;
    }
    bool ok = tc.transcode_image_level(level, 0, 0, out, units, fmt, 0);
    return ok ? 1 : 0;
}

}
