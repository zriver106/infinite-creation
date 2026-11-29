import sys
import unittest
from pathlib import Path
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools' / 'scene_render'))
from rig_render import people_for_frame


class BackgroundTests(unittest.TestCase):
    def setUp(self):
        self.master = {'seats': [{'id': 'T1-S1', 'table': 'T1', 'at': [0, 0]}, {'id': 'T1-S2', 'table': 'T1', 'at': [2, 0]}]}

    def test_endpoint_filter_before_dedup(self):
        rig = {'people': [{'role': 'A', 'x': 0, 'y': 0, 'pose': 'sit', 'only': 'first'}, {'role': 'A', 'x': 2, 'y': 0, 'pose': 'sit', 'only': 'last'}]}
        first = people_for_frame(self.master, rig, 'first')
        last = people_for_frame(self.master, rig, 'last')
        self.assertEqual([(p['x'], p['role']) for p in first], [(2, 'bg'), (0, 'A')])
        self.assertEqual([(p['x'], p['role']) for p in last], [(0, 'bg'), (2, 'A')])

    def test_standing_actor_and_named_conflicts(self):
        named = [{'role': 'A', 'x': 0, 'y': 0, 'pose': 'stand'}, {'role': 'B', 'x': 0, 'y': 0, 'pose': 'sit'}]
        got = people_for_frame(self.master, {'people': named}, 'first')
        self.assertEqual([p['role'] for p in got], ['bg', 'A', 'B'])
        self.assertEqual(got[-2:], named)

    def test_background_dedup_after_frame_filter(self):
        bg = {'role': 'bg', 'x': 0, 'y': 0, 'seat': 'T1-S1'}
        rig = {'people': [dict(bg, only='first', yaw=11), dict(bg, only='last', yaw=22), dict(bg, only='last', yaw=33)]}
        for which, yaw in [('first', 11), ('last', 22)]:
            got = people_for_frame(self.master, rig, which)
            self.assertEqual(len(got), 2)
            self.assertEqual(got[0]['yaw'], yaw)

    def test_explicit_empty_disables_fill_and_legacy_still_fills(self):
        self.assertEqual(people_for_frame(self.master, {'bg_from_master': False, 'people': []}, 'first'), [])
        self.assertEqual(len(people_for_frame(self.master, {}, 'first')), 2)

    def test_different_nearby_background_seats_not_merged(self):
        bg = [{'role': 'bg', 'x': 0, 'y': 0, 'seat': 'A'}, {'role': 'bg', 'x': .3, 'y': 0, 'seat': 'B'}]
        self.assertEqual(people_for_frame({}, {'bg_from_master': False, 'people': bg}, 'first'), bg)


if __name__ == '__main__':
    unittest.main()
