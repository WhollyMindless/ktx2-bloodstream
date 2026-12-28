#include "basisu_transcoder.h"
#include <cstdio>
#include <cstdlib>
#include <vector>
#include <cstdint>

extern "C" {
uint32_t ktx2tc_size_fmt(const uint8_t*, size_t, uint32_t, uint32_t);
int ktx2tc_transcode_fmt(const uint8_t*, size_t, uint32_t, uint32_t, uint8_t*, size_t);
}

static std::vector<uint8_t> read_file(const char* path) {
    FILE* f = fopen(path, "rb");
    if (!f) { fprintf(stderr, "cannot open %s\n", path); exit(1); }
    fseek(f, 0, SEEK_END); long n = ftell(f); fseek(f, 0, SEEK_SET);
    std::vector<uint8_t> buf(n);
    if (n > 0 && fread(buf.data(), 1, n, f) != (size_t)n) { fprintf(stderr, "read fail\n"); exit(1); }
    fclose(f);
    return buf;
}

int main(int argc, char** argv) {
    const char* path = argc > 1 ? argv[1] : "testdata/test_uastc.ktx2";
    auto data = read_file(path);
    printf("file: %s (%zu bytes)\n", path, data.size());

    basist::basisu_transcoder_init();
    basist::ktx2_transcoder probe;
    if (!probe.init(data.data(), (uint32_t)data.size())) { fprintf(stderr, "init failed\n"); return 1; }
    const uint32_t w = probe.get_width(), h = probe.get_height();
    printf("level 0: %ux%u, source basis format id %d\n\n", w, h, (int)probe.get_basis_tex_format());

    using fmt = basist::transcoder_texture_format;
    struct F { uint32_t id; const char* name; };
    F fmts[] = {
        { (uint32_t)fmt::cTFRGBA32,           "RGBA32" },
        { (uint32_t)fmt::cTFBC7_RGBA,         "BC7" },
        { (uint32_t)fmt::cTFBC3_RGBA,         "BC3 (DXT5)" },
        { (uint32_t)fmt::cTFASTC_LDR_4x4_RGBA,"ASTC 4x4" },
        { (uint32_t)fmt::cTFETC2_RGBA,        "ETC2" },
    };

    int failures = 0;
    printf("%-12s %4s %10s %10s %6s  %s\n", "format", "id", "size(w)", "size(exp)", "bpp", "check");
    for (auto& mf : fmts) {
        auto tf = (fmt)mf.id;
        bool supported = basist::basis_is_format_supported(tf, probe.get_basis_tex_format());
        uint32_t got = ktx2tc_size_fmt(data.data(), data.size(), 0, mf.id);
        uint32_t exp = basist::basis_compute_transcoded_image_size_in_bytes(tf, w, h);
        std::vector<uint8_t> buf(got ? got : 1);
        int ok = got ? ktx2tc_transcode_fmt(data.data(), data.size(), 0, mf.id, buf.data(), buf.size()) : 0;
        bool nonzero = false;
        for (auto b : buf) if (b) { nonzero = true; break; }
        bool size_ok = (got == exp && got > 0);
        bool pass = supported && ok == 1 && size_ok && nonzero;
        if (!pass) failures++;
        printf("%-12s %4u %10u %10u %6.2f  %s%s%s%s\n",
               mf.name, mf.id, got, exp, 8.0 * (double)(got ? got : 0) / (double)(w * h),
               supported ? "" : "[unsup] ",
               ok == 1 ? "" : "[FAIL-transcode] ",
               size_ok ? "" : "[FAIL-size] ",
               nonzero ? "" : "[FAIL-empty] ");
    }
    printf("\n%s (%d failure%s)\n", failures == 0 ? "ALL PASS" : "FAILURES", failures, failures == 1 ? "" : "s");
    return failures == 0 ? 0 : 1;
}
