"""Run with --binary /path/to/stash. No web UI or connection to a real library."""
import argparse
import time
import subprocess
from datetime import datetime, timedelta

from test_dirty_compactor_stash_integration import Fixture, wait_for


def exercise(fixture):
    fixture.gql("mutation{reloadPlugins}")
    fixture.gql("mutation{setPluginsEnabled(enabledMap:{dirtyPlugins:true,dirtyTasks:true})}")

    def configure(**changes):
        snapshot = fixture.op("getTaskSettings", section="execution")
        return fixture.op("saveTaskSettings", section="execution", expectedRevision=snapshot["revision"],
                          settings={**snapshot["settings"], **changes})

    def connected():
        result = fixture.op("listenerStatus")
        return result["state"] == "connected" and not result["failed"]

    def last_backup():
        return fixture.op("backupStatus").get("success", {}).get("time", 0)

    assert not last_backup()
    try:
        configure(listener="python", backup="scan")
        wait_for(connected, timeout=15)
        fixture.scan()
        wait_for(last_backup, timeout=20)
        print("PASS: Scan queued a real backup without a browser", flush=True)
        previous = last_backup()
        configure(backup="generate")
        fixture.gql("mutation { metadataGenerate(input:{}) }")
        wait_for(lambda: last_backup() > previous, timeout=20)
        print("PASS: Generate queued a real backup without a browser", flush=True)
        # Restart the disposable Stash process on its original port. The listener must
        # reconnect on its own, without the browser's checkSchedules operation.
        command = fixture.process.args
        fixture.process.terminate()
        fixture.process.wait(timeout=15)
        time.sleep(3)
        fixture.process = subprocess.Popen(command, cwd=fixture.root, stdout=fixture.log, stderr=fixture.log,
                                           creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        wait_for(connected, timeout=40)
        previous = last_backup()
        configure(backup="scan")
        fixture.scan()
        wait_for(lambda: last_backup() > previous, timeout=20)
        print("PASS: Listener reconnected after restarting Stash", flush=True)
        previous = last_backup()
        slot = (datetime.now() + timedelta(seconds=48)).replace(second=0, microsecond=0) + timedelta(minutes=1)
        configure(backup="schedule", schedules={"backup": {"time": slot.strftime("%H:%M"), "days": [slot.weekday()]}})
        wait_for(lambda: last_backup() > previous, timeout=130)
        assert last_backup() >= slot.timestamp()
        print("PASS: Scheduled backup ran without a browser", flush=True)
        fixture.op("restartListener")
        wait_for(connected, timeout=15)
    finally:
        configure(listener="browser", backup="manual")
    assert fixture.op("listenerStatus")["state"] == "browser"
    time.sleep(2.5)
    assert fixture.op("listenerStatus")["state"] == "browser"
    print("PASS: Switching back to Browser revoked the background listener", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--binary", required=True)
    fixture = Fixture(parser.parse_args().binary)
    try:
        exercise(fixture)
    except Exception:
        print((fixture.root / "stash.log").read_text(encoding="utf-8", errors="replace")[-2300:])
        raise
    finally:
        fixture.close()
