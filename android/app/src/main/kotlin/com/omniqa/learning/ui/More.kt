package com.omniqa.learning.ui

import androidx.compose.runtime.Composable
import com.omniqa.learning.core.Route

@Composable fun MorePages(route: Route) = when (route) {
    is Route.Content -> ContentPage(route.id)
    is Route.EditContent -> EditContentPage(route)
    is Route.File -> FilePage(route)
    is Route.Take -> TakePage(route.id)
    is Route.TryQuiz -> TryQuizPage(route.id)
    is Route.Result -> ResultPage(route.id)
    is Route.Stats -> StatsPage(route.id)
    is Route.Grade -> GradePage(route)
    is Route.EditQuiz, is Route.OldEdit -> EditQuizPage(route)
    is Route.Review -> ReviewPage(route.id)
    Route.OldTopics -> OldTopicsPage()
    is Route.OldTopicPage -> OldTopicView(route.id)
    is Route.OldTake -> OldTakePage(route)
    is Route.OldGrade -> OldGradePage(route.id)
    is Route.OldRank -> OldRankPage(route.id)
    Route.Steer -> SteerPage()
    Route.Week -> WeekPage()
    is Route.Day -> DayPage(route.day)
    Route.Similar -> SimilarList()
    is Route.Topic -> TopicPage(route.id, route.book)
    is Route.Read -> ReadPage(route.id)
    Route.Pushed -> PushedList()
    Route.QuizSets -> QuizSetsPage()
    is Route.QuizSet -> QuizSetPage(route.id)
    Route.Books -> BooksPage()
    is Route.BookPage -> BookPage(route.key)
    is Route.BookPart -> BookPartPage(route)
    Route.PlanPage -> SourcesPage()
    else -> Page("") { block { Empty(Glyph.Warn, "没有这个页面") } }
}
