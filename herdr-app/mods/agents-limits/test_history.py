import time
import unittest

from limits import cursor_history

DAY = 86400
START = 1796083200
NOW = START + 14 * DAY
PAID = 'USAGE_EVENT_KIND_USAGE_BASED'


def charge(hour, cents, key):
    return dict(usageEventId=key, timestamp=str((START + hour * 3600 + 60) * 1000),
                kind=PAID, chargedCents=cents, model='model', conversationId='private',
                tokenUsage={'inputTokens': 16, 'cacheReadTokens': 12, 'outputTokens': 2})


def page(*rows, total=None):
    return {'totalUsageEventsCount': total if total is not None else len(rows), 'usageEventsDisplay': list(rows)}


class HistoryTest(unittest.TestCase):
    def read(self, *pages, used=100):
        def report(method, query, timeout):
            self.assertEqual(method, 'GetFilteredUsageEvents')
            self.assertEqual((query['teamId'], query['userId']), (12, 16))
            return pages[query['page'] - 1]
        return cursor_history(report, {'start': START, 'reset': START+31*DAY, 'usedCents': used},
                              12, 16, NOW, time.monotonic() + 12)

    def test_complete_pages_with_fractional_cents_and_included_activity(self):
        included = dict(charge(2, 200, 'included'), kind='USAGE_EVENT_KIND_INCLUDED_IN_BUSINESS')
        first = page(charge(48, 0.42, 'a'), included, total=4)
        second = page(charge(1, 30.38, 'b'), charge(1, 69.32, 'c'), total=4)
        history = self.read(first, second)
        self.assertEqual([p[1] for p in history['points']], [99.7, 100.12])
        self.assertEqual(history['models'], [['model', 3, 90, 100.12]])
        self.assertNotIn('private', str(history))
        self.assertEqual(len(history['buckets']), 2)
        self.assertEqual(history['buckets'][0][1:3], ['model', 2])
        self.assertEqual(history['buckets'][0][4:8], [32, 4, 0, 24])
        self.assertEqual(len(history['sessions']), 1)
        self.assertEqual(history['sessions'][0][1], 90)
        self.assertEqual(history['revision'], self.read(first, second)['revision'])

    def test_variants_in_same_hour_stay_separate_and_chat_ids_are_optional(self):
        a = dict(charge(1, 20, 'a'), model='claude-opus-5-5-max')
        b = dict(charge(1, 80, 'b'), model='claude-opus-5-5-xhigh', conversationId=None)
        both = self.read(page(a, b))
        self.assertEqual({row[1] for row in both['buckets']}, {a['model'], b['model']})
        self.assertEqual(both['tokens'], 60)
        self.assertEqual(both['sessions'][0][1], 30)
        self.assertEqual(self.read(page(b, a))['revision'], both['revision'])
        self.assertNotEqual(self.read(page(a, dict(b, model='changed')))['revision'], both['revision'])
        self.assertIsNone(self.read(page(a, dict(b, tokenUsage={'outputTokens': -1}))))

    def test_same_hour_same_model_separate_sessions(self):
        a = charge(3, 30, 'a')
        b = dict(charge(3, 60, 'b'), conversationId='second-secret')
        c = dict(charge(3, 10, 'c'), conversationId=None)
        history = self.read(page(a, b, c))
        self.assertEqual(len(history['sessions']), 2)
        self.assertEqual(sorted(x[8] for x in history['buckets']), [-1, 0, 1])
        self.assertEqual(len({s[3] for s in history['sessions']}), 2)
        self.assertNotIn('second-secret', str(history))
        self.assertNotIn('private', str(history))
        for row in history['buckets']:
            if row[8] >= 0:
                self.assertEqual(row[3], history['sessions'][row[8]][2])
        self.assertEqual(history['revision'], self.read(page(c, b, a))['revision'])

    def test_missing_pages_mismatches_and_overlapping_results(self):
        a = charge(12, 50, 'a')
        self.assertIsNone(self.read(page(a)))
        self.assertIsNone(self.read(page(a, a)))
        self.assertIsNone(self.read(page(a, total=2), {}))
        self.assertIsNone(self.read(page(a, total=2), page(charge(2, 50, 'b'), total=3)))
        self.assertIsNone(self.read(page(charge(-3, 100, 'c'))))
        self.assertIsNone(self.read({}, used=0))
        self.assertEqual(self.read(page(), used=0)['points'], [])


if __name__ == '__main__':
    unittest.main()
