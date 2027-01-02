#include <node_api.h>
#include "tiles.h"

// Borrow tightly bounded, synchronous views. Neither the addon nor the Blood
// kernel retains a pointer after returning to the capture owner.
typedef struct { void *data; size_t len; } View;

static bool view(napi_env env, napi_value value, napi_typedarray_type expected, size_t limit, View *out) {
    napi_typedarray_type type;
    if (napi_get_typedarray_info(env, value, &type, &out->len, &out->data, NULL, NULL) != napi_ok) return false;
    return type == expected && out->data && out->len && out->len <= limit;
}

static bool overlap(View bytes, View counts) {
    uintptr_t a = (uintptr_t)bytes.data, b = (uintptr_t)counts.data;
    return a < b + 2 * counts.len && b < a + bytes.len;
}

static napi_value compare(napi_env env, napi_callback_info info) {
    napi_value args[8], out;
    size_t argc = 8;
    View a, b, rows, counts;
    uint32_t dims[5];
    if (napi_get_cb_info(env, info, &argc, args, NULL, NULL) != napi_ok || (argc != 6 && argc != 7)) goto invalid;
    if (!view(env, args[0], napi_uint8_array, 1152*1152*3, &a) ||
        !view(env, args[1], napi_uint8_array, 1152*1152*3, &b) || a.len != b.len) goto invalid;
    for (size_t i = 0; i < (argc == 6 ? 2 : 5); i++) {
        double x;
        if (napi_get_value_double(env, args[i+2], &x) != napi_ok || !(x >= 0 && x <= 1152) || x != (uint32_t)x) goto invalid;
        dims[i] = (uint32_t)x;
    }
    double result;
    if (argc == 6) {
        if (!view(env, args[4], napi_uint8_array, 1152, &rows) ||
            !view(env, args[5], napi_uint16_array, 36*36, &counts) ||
            overlap(a, counts) || overlap(b, counts) || overlap(rows, counts)) goto invalid;
        result = diff_rgb(a.data, a.len, b.data, b.len, dims[0], dims[1], rows.data, rows.len, counts.data, counts.len);
        if (result == INT32_MAX) goto invalid;
    } else {
        result = ssim(a.data, a.len, b.data, b.len, dims[0], dims[1], dims[2], dims[3], dims[4]);
        if (result == -2.0) goto invalid;
    }
    if (napi_create_double(env, result, &out) == napi_ok) return out;
invalid:
    napi_throw_error(env, NULL, "voice_tiles_invalid");
    return NULL;
}

NAPI_MODULE_INIT() {
    napi_value fn;
    if (napi_create_function(env, "compareTiles", NAPI_AUTO_LENGTH, compare, NULL, &fn) != napi_ok) return NULL;
    return fn;
}
