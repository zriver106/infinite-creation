"""CPU geometry contracts; no production inputs, media writes or GPU calls."""
import math
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'tools' / 'scene_render'))
import rig_render as R


ANGLES = (0, 45, 90, 180, 89.5, 187.525)


def vertices(faces):
    return [p for face, _ in faces for p in face]


def center(faces):
    points = set(vertices(faces))
    return tuple(sum(p[i] for p in points) / len(points) for i in range(3))


class PersonOrientationTests(unittest.TestCase):
    def assertPoint(self, actual, expected):
        for a, e in zip(actual, expected):
            self.assertAlmostEqual(a, e, places=10)

    def test_compass_basis_and_local_face_colors(self):
        for angle, forward, right in [(0, (0, 1), (1, 0)),
                                      (45, (2**-.5, 2**-.5), (2**-.5, -2**-.5)),
                                      (90, (1, 0), (0, -1)),
                                      (180, (0, -1), (-1, 0))]:
            with self.subTest(angle=angle):
                faces = R.person_box(4, 3, angle, -1, -2, 0, 1, 2, 1,
                                     {'side': 'skin', 's': 'hair'})
                self.assertPoint(center([faces[1]]), (4 + 2*forward[0], 3 + 2*forward[1], .5))
                self.assertPoint(center([faces[3]]), (4 + right[0], 3 + right[1], .5))
                self.assertEqual(faces[2][1], 'hair')

    def test_every_vertex_is_single_rigid_rotation(self):
        # Includes arms and all head faces: catches center-only rotation,
        # angle-rounded hair, axis-aligned limbs, and double rotation.
        for make in (R.seated, R.standing):
            base = make(0, 0, 0, (1, 2, 3))
            for angle in ANGLES:
                with self.subTest(pose=make.__name__, angle=angle):
                    actual = make(4.78, 2.58, angle, (1, 2, 3))
                    self.assertEqual(len(actual), len(base))
                    c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))
                    for (old, old_col), (new, new_col) in zip(base, actual):
                        self.assertEqual(old_col, new_col)
                        for (x, y, z), p in zip(old, new):
                            self.assertPoint(p, (4.78 + c*x + s*y, 2.58 - s*x + c*y, z))

    def test_floor_seat_and_head_anchors_and_height(self):
        for angle in ANGLES:
            sit = R.seated(4.78, 2.58, angle, R.SHIRT)
            stand = R.standing(4.78, 2.58, angle, R.SHIRT)
            self.assertPoint(center(sit[:5]), (4.78, 2.58, .535))
            self.assertPoint(center(sit[10:15]), (4.78, 2.58, 1.26))
            self.assertPoint(center(stand[:10]), (4.78, 2.58, .46))
            self.assertPoint(center(stand[25:30]), (4.78, 2.58, 1.64))
            self.assertEqual((min(p[2] for p in vertices(sit)), max(p[2] for p in vertices(sit))), (.45, 1.38))
            self.assertEqual((min(p[2] for p in vertices(stand)), max(p[2] for p in vertices(stand))), (0, 1.76))

    def test_limb_sides_and_forward_arms_never_flip(self):
        for angle in ANGLES:
            c, s = math.cos(math.radians(angle)), math.sin(math.radians(angle))
            stand = R.standing(0, 0, angle, R.SHIRT)
            sit = R.seated(0, 0, angle, R.SHIRT)
            for start, side in [(0, 1), (5, -1)]:
                leg = center(stand[start:start+5])
                self.assertAlmostEqual(leg[0]*c - leg[1]*s, side*.1)
            for start, side in [(20, 1), (25, -1)]:
                arm = center(sit[start:start+5])
                self.assertAlmostEqual(arm[0]*c - arm[1]*s, side*.17)
                self.assertAlmostEqual(arm[0]*s + arm[1]*c, .16)
                # Limb length/width must not inflate with diagonal yaw.
                face = sit[start][0]
                self.assertAlmostEqual(math.dist(face[0], face[1]), .1)
                self.assertAlmostEqual(math.dist(face[1], face[2]), .52)

    def test_back_hair_and_nose_follow_continuous_heading(self):
        for angle in ANGLES:
            for make, head, nose in [(R.seated, 10, 15), (R.standing, 25, 30)]:
                f = make(0, 0, angle, R.SHIRT)
                a = math.radians(angle)
                back = center([f[head+2]])
                front = center(f[nose:nose+5])
                self.assertPoint(back[:2], (-.11*math.sin(a), -.11*math.cos(a)))
                self.assertPoint(front[:2], (.13*math.sin(a), .13*math.cos(a)))
                self.assertEqual(f[head+2][1], R.HAIR)

    def test_actual_jiang_heading_projects_toward_han_on_left(self):
        cam = R.SS.Cam((6, 5, 1.6), R.math_deg(187.525), -12, 1280, 720,
                       hfov_deg=math.degrees(2*math.atan(18/20)))
        mesh = R.seated(4.78, 2.58, 89.5, R.SHIRT, arms=False)
        nose = center(mesh[15:20])
        head_at_nose_height = (4.78, 2.58, nose[2])
        project = lambda p: cam.proj(cam.to_cam(p))
        hx = project(head_at_nose_height)[0]
        nx = project(nose)[0]
        self.assertAlmostEqual(nx - hx, -34.035562, places=5)
        self.assertLess(project((7, 2.6, nose[2]))[0], nx)

    def test_person_entry_point_retains_pose_arms_and_does_not_mutate_input(self):
        for pose, count in [('sit', 20), ('stand', 35)]:
            p = {'x': 4.78, 'y': 2.58, 'yaw': 89.5, 'pose': pose, 'role': '江澈', 'col': [10, 20, 30]}
            original = dict(p)
            got = R.person_faces(p)
            self.assertEqual(len(got), count)
            self.assertEqual(p, original)
        self.assertEqual(len(R.person_faces(dict(p, pose='sit', role='bg'))), 30)

    def test_public_furniture_box_remains_axis_aligned(self):
        f = R.box(1, 2, 3, 4, 5, 6, {'side': (1, 2, 3)})
        self.assertEqual(f[0][0], [(1, 2, 6), (4, 2, 6), (4, 5, 6), (1, 5, 6)])

    def test_cpu_raster_accepts_rotated_faces_with_finite_depth(self):
        cam = R.SS.Cam((6, 5, 1.6), R.math_deg(187.525), -12, 320, 180,
                       hfov_deg=math.degrees(2*math.atan(18/20)))
        for make in (R.seated, R.standing):
            for yaw in ANGLES:
                with self.subTest(pose=make.__name__, yaw=yaw):
                    image = R.SS.raster(cam, [], make(4.78, 2.58, yaw, R.SHIRT))
                    self.assertEqual(image.size, (320, 180))
                    depth = R.SS.LAST['zb']
                    finite = depth[R.np.isfinite(depth)]
                    self.assertGreater(finite.size, 50)
                    self.assertGreater(float(finite.min()), 0)


if __name__ == '__main__':
    unittest.main()
