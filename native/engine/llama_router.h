#pragma once
#include <string_view>
#include "su_engine.h"
const su_engine_api* llama_router_api();
double router_speed(std::string_view metrics);   // tokens a second from its /metrics text; NaN: none there
