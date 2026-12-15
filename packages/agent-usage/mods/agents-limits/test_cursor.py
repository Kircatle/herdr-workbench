import json
import unittest
from unittest.mock import Mock, patch

from limits import cursor


def response(status, body=None):
    return Mock(status=status, read=Mock(return_value=json.dumps(body).encode()))


class CursorTest(unittest.TestCase):
    def poll(self, first, team=12, user=16):
        account = {"activeTeamId": team, "userId": user, "email": "private@example.org"}
        config = json.dumps({"authInfo": account})
        plan = {"planUsage": {"totalPercentUsed": 25}, "billingCycleEnd": 1797344562954}
        with patch("limits.subprocess.run", return_value=Mock(returncode=0, stdout=b"secret")), \
             patch("limits.Path.read_text", return_value=config), \
             patch("limits.http.client.HTTPSConnection") as connection:
            connection.return_value.getresponse.side_effect = [first, response(200, plan)]
            result = cursor()
        self.assertNotIn(account["email"], str(result))
        self.assertNotIn("secret", str(result))
        return result

    def test_transient_errors_keep_the_plan_scoped_to_the_same_team_member(self):
        member = {"userId": 16, "effectivePerUserLimitDollars": 100, "spendCents": 7525,
                  "includedPercentUsed": 10}
        full = self.poll(response(200, {"teamMemberSpend": [member]}))
        self.assertEqual(full["teamSpend"]["limitCents"], 10000)
        self.assertRegex(full["teamKey"], r"^[a-f0-9]{64}$")
        for failure in [TimeoutError(), response(503), response(429)]:
            partial = self.poll(failure)
            self.assertTrue(partial["teamUnavailable"])
            self.assertEqual(partial["teamKey"], full["teamKey"])
            self.assertEqual(partial["windows"][0]["left"], 75)
            self.assertNotIn("teamSpend", partial)
        self.assertNotEqual(self.poll(TimeoutError(), team=13)["teamKey"], full["teamKey"])
        self.assertNotEqual(self.poll(TimeoutError(), user=17)["teamKey"], full["teamKey"])

    def test_denied_access_missing_member_or_removed_limit_does_not_enable_fallback(self):
        for reply in [response(403), response(200, {"teamMemberSpend": []}),
                      response(200, {"teamMemberSpend": [{"userId": 16, "monthlyLimitDollars": 0}]})]:
            snapshot = self.poll(reply)
            self.assertNotIn("teamUnavailable", snapshot)
            self.assertNotIn("teamSpend", snapshot)
            self.assertEqual(snapshot["windows"][0]["left"], 75)
