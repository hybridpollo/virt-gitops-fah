"""Client for the public Folding@home stats API (https://api.foldingathome.org)."""

import json
import urllib.parse
import urllib.request

USER_AGENT = "fah-stats-dashboard/1.0"


class FahApiError(Exception):
    pass


class FahApi:
    def __init__(self, base_url, timeout=30):
        self.base_url = base_url
        self.timeout = timeout

    def _get(self, path):
        req = urllib.request.Request(
            self.base_url + path,
            headers={"User-Agent": USER_AGENT, "Accept": "application/json"},
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                return json.load(resp)
        except Exception as exc:  # network, HTTP and JSON errors alike
            raise FahApiError(f"GET {path} failed: {exc}") from exc

    def team(self, team_id):
        """Team totals: id, name, score, wus, rank."""
        return self._get(f"/team/{int(team_id)}")

    def team_members(self, team_id):
        """Every member of the team, highest score first.

        The API answers with a header row followed by data rows:
        [["name","id","rank","score","wus"], ["BRZfan", 98726, 1787, 3014800827, 21248], ...]
        """
        rows = self._get(f"/team/{int(team_id)}/members")
        if not rows:
            return []
        header, data = rows[0], rows[1:]
        members = [dict(zip(header, row)) for row in data]
        members.sort(key=lambda m: m.get("score") or 0, reverse=True)
        return members

    def donor(self, name):
        """Donor totals: name, id, score, wus, rank, active_7, active_50, last, teams."""
        return self._get("/user/" + urllib.parse.quote(name, safe=""))
