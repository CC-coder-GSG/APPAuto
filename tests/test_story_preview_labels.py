"""需求预览：模块 / 计划显示禅道网页上的名称，而不是内部编号。"""
from app.api.routes import zentao_hydrate
from app.services.zentao_normalizer import normalize_story_detail, story_label_gaps


V2_STORY = {"id": 7301, "title": "七参数", "status": "active", "stage": "testing",
            "module": 1234, "plan": ",591,", "product": 15}
PAGE = {"story": {"id": 7301, "module": "1234", "planTitle": {"591": "4.0.5.0 迭代"}},
        "modulePath": [{"id": 12, "name": "测量"}, {"id": 1234, "name": "坐标系转换"}]}


def test_v2_ids_are_gaps_and_titles_are_not():
    assert story_label_gaps(V2_STORY) == (True, [591])
    named = {**V2_STORY, "moduleTitle": "坐标系转换", "planTitle": {"591": "4.0.5.0 迭代"}}
    assert story_label_gaps(named) == (False, [])
    assert story_label_gaps({"id": 1, "module": 0, "plan": ""}) == (False, [])


def test_page_supplies_module_path_and_plan_title():
    d = normalize_story_detail(V2_STORY, page=PAGE)
    assert d["module"] == "测量 / 坐标系转换" and d["plan"] == "4.0.5.0 迭代"


def test_ids_never_leak_when_names_are_unavailable():
    d = normalize_story_detail(V2_STORY)
    assert d["module"] == "" and d["plan"] == ""
    d = normalize_story_detail(V2_STORY, plan_titles={591: "4.0.5.0 迭代"})
    assert d["plan"] == "4.0.5.0 迭代"
    d = normalize_story_detail({**V2_STORY, "plan": {"591": "旧接口计划名"}})
    assert d["plan"] == "旧接口计划名"


class _Client:
    def __init__(self, page=None, plans=None, page_error=False):
        self.page, self.plans, self.page_error, self.calls = page, plans or {}, page_error, []

    def get_page(self, path):
        self.calls.append(path)
        if self.page_error:
            raise RuntimeError("页面不可用")
        return self.page

    def get(self, path, params=None):
        self.calls.append(path)
        pid = int(path.rsplit("/", 1)[1])
        if pid not in self.plans:
            raise RuntimeError("404")
        return {"id": pid, "title": self.plans[pid]}


def test_route_reads_page_and_falls_back_to_plan_detail():
    client = _Client(page=PAGE)
    page, titles = zentao_hydrate._story_label_sources(client, 7301, V2_STORY)
    assert page is PAGE and titles == {} and client.calls == ["story-view-7301.json"]

    client = _Client(page_error=True, plans={591: "4.0.5.0 迭代"})
    page, titles = zentao_hydrate._story_label_sources(client, 7301, V2_STORY)
    assert page is None and titles == {591: "4.0.5.0 迭代"}

    named = {**V2_STORY, "moduleTitle": "坐标系转换", "planTitle": {"591": "4.0.5.0 迭代"}}
    client = _Client()
    assert zentao_hydrate._story_label_sources(client, 7301, named) == (None, {}) and client.calls == []
