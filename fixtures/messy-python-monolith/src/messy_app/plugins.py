"""Dynamic plugin loader containing residual unknowns."""

import importlib


def load_plugin_by_name(module_name: str, hook_name: str, payload: dict[str, object]) -> object:
    mod = importlib.import_module(module_name)
    handler = getattr(mod, hook_name)
    setattr(mod, "LAST_PAYLOAD", payload)
    return handler(payload)


def run_legacy_expression(expr: str, script: str, dynamic_mod: str) -> object:
    loaded = __import__(dynamic_mod)
    exec(script, {"loaded": loaded})
    return eval(expr, {"loaded": loaded})
