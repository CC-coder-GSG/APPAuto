from __future__ import annotations

from app.models.audit import AuditLog
from app.models.browser_sync_event import BrowserSyncEvent
from app.models.build_record import BuildRecord
from app.models.build_verify import BuildVerifyConfirmation, BuildVerifyItem
from app.models.bug import BugTracking
from app.models.bugly import (
    BuglyApplication, BuglyIssue, BuglyReport, BuglyReportRevision,
    BuglyImportBatch, BuglyGrant, BuglyPublication,
)
from app.models.cad_test import CadAttachment, CadBoard, CadCustomColumn, CadItem, CadItemFile, CadItemFolder, CadRecord, CadVersion
from app.models.case_review import TestCaseReview
from app.models.competitor_analysis import CompetitorAnalysisReport
from app.models.daily_article import DailyArticleRead
from app.models.push_device import PushDevice
from app.models.database_compare import DatabaseCompareInput, DatabaseCompareTask
from app.models.enums import (
    AssessmentStatus,
    BugSourceType,
    FeedbackStatus,
    QuestionType,
    RequirementStatus,
    SubmissionStatus,
    TaskBoardPriority,
    TaskBoardStatus,
    TaskBoardTargetType,
    TerminalControlMode,
    TerminalDeviceStatus,
    TerminalLockHolderKind,
    TerminalLockReleaseReason,
    TerminalLockType,
    TestResultStatus,
    UserRole,
    VersionType,
)
from app.models.execution import TestExecution
from app.models.feature_tree import (
    FeatureTreeAssignment,
    FeatureTreeBugLink,
    FeatureTreeCaseLink,
    FeatureTreeLog,
    FeatureTreeMark,
    FeatureTreeNode,
)
from app.models.holiday import Holiday
from app.models.feedback import FeedbackAttachment, FeedbackBugLink, FeedbackRecord
from app.models.field_test import FieldTestBugLink, FieldTestPurposeType, FieldTestRecord, FieldTestResultStatus
from app.models.final_test_record import FinalTestRecord
from app.models.learning import (
    Assessment,
    AssessmentAnswer,
    AssessmentQuestion,
    AssessmentSubmission,
    LearningMaterial,
    LearningTopic,
)
from app.models.learning_quiz import (
    FillGradingMode,
    LearningAnswer,
    LearningContent,
    LearningContentAttachment,
    LearningContentKind,
    LearningQuestion,
    LearningQuestionType,
    LearningQuiz,
    LearningQuizStatus,
    LearningSubmission,
)
from app.models.requirement import Requirement
from app.models.requirement_assignee import RequirementAssignee
from app.models.requirement_change_retest import RequirementChangeRetest
from app.models.requirement_retest_record import RequirementRetestRecord
from app.models.requirement_status_history import RequirementStatusHistory
from app.models.software import SoftwareProduct
from app.models.stage5 import BugStage5Record
from app.models.story_ai_result import StoryAIResult
from app.models.zentao_ai_case import AICaseWorkspace, AICaseDraft, AICasePushBatch, AICasePushItem
from app.models.sync_lock import SyncLock
from app.models.task_board import TaskBoardTask, TaskBoardUpdate
from app.models.terminal_device import TerminalDevice
from app.models.terminal_device_lock import TerminalDeviceLock
from app.models.terminal_stream_ticket import TerminalStreamTicket
from app.models.testcase import TestCase
from app.models.user import User
from app.models.user_ai_provider_config import UserAIProviderConfig
from app.models.user_jenkins_binding import UserJenkinsBinding
from app.models.user_zentao_binding import UserZentaoBinding
from app.models.version import Version
from app.models.zentao_task_mirror import ZentaoTaskMirror
from app.models.zentao_testcase_mirror import ZentaoTestCaseMirror
from app.models.automation import AutomationRepository, AutomationRun, AutomationCaseResult, AutomationIntegrationCredential

__all__ = [
    "AutomationRepository", "AutomationRun", "AutomationCaseResult", "AutomationIntegrationCredential",
    "AICaseWorkspace", "AICaseDraft", "AICasePushBatch", "AICasePushItem",
    "BuglyApplication", "BuglyIssue", "BuglyReport", "BuglyReportRevision",
    "BuglyImportBatch", "BuglyGrant", "BuglyPublication",
    "AuditLog",
    "BrowserSyncEvent",
    "BuildRecord",
    "BuildVerifyConfirmation",
    "BuildVerifyItem",
    "BugSourceType",
    "BugStage5Record",
    "BugTracking",
    "CadAttachment",
    "CadBoard",
    "CadCustomColumn",
    "CadItem",
    "CadItemFile",
    "CadItemFolder",
    "CadRecord",
    "CadVersion",
    "CompetitorAnalysisReport",
    "DailyArticleRead",
    "PushDevice",
    "DatabaseCompareInput",
    "DatabaseCompareTask",
    "FeatureTreeAssignment",
    "FeatureTreeBugLink",
    "FeatureTreeCaseLink",
    "FeatureTreeLog",
    "FeatureTreeMark",
    "FeatureTreeNode",
    "FeedbackStatus",
    "FeedbackAttachment",
    "FeedbackBugLink",
    "FeedbackRecord",
    "FieldTestBugLink",
    "FieldTestPurposeType",
    "FieldTestRecord",
    "FieldTestResultStatus",
    "FinalTestRecord",
    "Holiday",
    "Assessment",
    "AssessmentAnswer",
    "AssessmentQuestion",
    "AssessmentStatus",
    "AssessmentSubmission",
    "LearningMaterial",
    "LearningTopic",
    "FillGradingMode",
    "LearningAnswer",
    "LearningContent",
    "LearningContentAttachment",
    "LearningContentKind",
    "LearningQuestion",
    "LearningQuestionType",
    "LearningQuiz",
    "LearningQuizStatus",
    "LearningSubmission",
    "QuestionType",
    "SubmissionStatus",
    "Requirement",
    "RequirementAssignee",
    "RequirementChangeRetest",
    "RequirementRetestRecord",
    "RequirementStatusHistory",
    "RequirementStatus",
    "SoftwareProduct",
    "StoryAIResult",
    "SyncLock",
    "TaskBoardPriority",
    "TaskBoardStatus",
    "TaskBoardTargetType",
    "TaskBoardTask",
    "TaskBoardUpdate",
    "TerminalControlMode",
    "TerminalDevice",
    "TerminalDeviceLock",
    "TerminalDeviceStatus",
    "TerminalLockHolderKind",
    "TerminalLockReleaseReason",
    "TerminalLockType",
    "TerminalStreamTicket",
    "TestCase",
    "TestCaseReview",
    "TestExecution",
    "TestResultStatus",
    "User",
    "UserAIProviderConfig",
    "UserJenkinsBinding",
    "UserRole",
    "UserZentaoBinding",
    "Version",
    "VersionType",
    "ZentaoTaskMirror",
    "ZentaoTestCaseMirror",
]
