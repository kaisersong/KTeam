#include <node_api.h>
#include "kernel.h"

static napi_value decide(napi_env env, napi_callback_info info) {
    size_t count = 7;
    napi_value args[7], result;
    uint64_t x[6];
    if (napi_get_cb_info(env, info, &count, args, NULL, NULL) != napi_ok || !count || count > 6) goto invalid;
    for (size_t i = 0; i < count; i++) {
        double value;
        if (napi_get_value_double(env, args[i], &value) != napi_ok ||
            !(value >= 0 && value <= 9007199254740992.0) || value != (double)(uint64_t)value) goto invalid;
        x[i] = (uint64_t)value;
    }
    uint64_t value = host_policy(x, count);
    if (!value || napi_create_double(env, (double)(value-1), &result) != napi_ok) goto invalid;
    return result;
invalid:
    napi_throw_error(env, NULL, "invalid_host_decision");
    return NULL;
}

static napi_value init(napi_env env, napi_value exports) {
    napi_value fn;
    if (napi_create_function(env, "decide", NAPI_AUTO_LENGTH, decide, NULL, &fn) != napi_ok) return NULL;
    return fn;
}
NAPI_MODULE(host_kernel, init)
