import importlib.util
import os
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


@unittest.skipUnless(os.name == "posix", "Private review storage requires POSIX")
class ReviewCacheLimits(unittest.TestCase):
    def test_eviction_keeps_indexes_and_newest_patches_within_both_budgets(self):
        path = Path(__file__).resolve().parents[1] / "packages/gitverse/mods/gitverse/cache_store.py"
        spec = importlib.util.spec_from_file_location("cache_store", path)
        cache = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(cache)
        self.assertEqual(cache.BY_REPO, 256 * 1024 ** 2)
        self.assertEqual(cache.TOTAL, 1024 ** 3)

        # Simulate compressed file sizes instead of creating a gigabyte of fixtures.
        def entry(repo, mb, age, version=None):
            name = cache.patch_name(repo, version) if version else repo + cache.SUFFIX
            return name, repo, SimpleNamespace(st_size=mb * cache.MIB, st_mtime_ns=-age)

        rows = [entry(repo, 1, 100) for repo in "abcde"]
        rows += [entry("a", 125, 1, "latest"), entry("a", 131, 2, "old")]
        rows += [entry(repo, 250, age, "latest") for age, repo in enumerate("bcde", 3)]
        with patch.object(cache, "inventory", return_value=rows), patch.object(cache, "remove") as remove:
            kept = cache.trim("a", ["latest", "old"])
        self.assertEqual(kept, [("latest", cache.patch_name("a", "latest"))])
        self.assertEqual([call.args[0] for call in remove.call_args_list],
                         [cache.patch_name("a", "old"), cache.patch_name("e", "latest")])
