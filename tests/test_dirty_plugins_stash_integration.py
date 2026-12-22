"""Opt-in hub checks with all seven staged plugins in an isolated Stash, never port 9999."""

from stash_fixture import REGISTRY, open_fixture, parse_arguments, serve, verify_served_bundle
from test_dirty_tasks_stash_integration import exercise, verify_frontend


def verify_hub_frontend(fixture):
    detail = verify_served_bundle(fixture, "DirtyPlugins", "dirtyPlugins", "dirtyPlugins.js",
                                  {"SettingsToggle": "Settings", "DirtyPluginsRoute": "Route"},
                                  required=("/components/Route.tsx", "/components/Controls.tsx", "/folderPicker.ts"))
    print("PASS: " + detail, flush=True)


def main():
    args = parse_arguments(__doc__)
    with open_fixture(args, *(plugin["directory"] for plugin in REGISTRY)) as fixture:
        loaded = fixture.gql("{plugins{id version enabled}}")["plugins"]
        assert {plugin["id"] for plugin in loaded} == {plugin["id"] for plugin in REGISTRY}
        assert all(plugin["enabled"] for plugin in loaded)
        verify_hub_frontend(fixture)
        verify_frontend(fixture)
        exercise(fixture)
        serve(args, fixture, "/plugins/dirty-plugins?plugin=multiscreen&docsCapture=1")


if __name__ == "__main__":
    main()
