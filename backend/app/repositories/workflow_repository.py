from datetime import datetime
from typing import Callable, Optional, List, Sequence, Dict, Any
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import select, text
from sqlalchemy.dialects.postgresql import insert

from app.models.workflow import RobotWorkflow, RobotWaypoint
from app.models.workflow_run import ACTIVE_RUN_STATUSES, SCREEN_RUN_PREFIX, WorkflowRun
from app.names import normalized_name
from app.repositories.base import BaseRepository

GUEST_SCENARIO_TRIGGER = "GUEST_SIMULATION"


class WorkflowRepository(BaseRepository[RobotWorkflow]):
    """
    Repository for Robot Stepflow Workflows and Waypoints.
    """

    def __init__(self, db: AsyncSession):
        super().__init__(db, RobotWorkflow)

    async def list_workflows(self) -> Sequence[RobotWorkflow]:
        """Fetch all workflows ordered by ID."""
        stmt = select(RobotWorkflow).where(RobotWorkflow.trigger_type != GUEST_SCENARIO_TRIGGER).order_by(RobotWorkflow.id.asc())
        res = await self.db.execute(stmt)
        return res.scalars().all()

    async def lock_robot_schedule(self, robot_id: str) -> None:
        if self.db.get_bind().dialect.name == "postgresql":
            await self.db.execute(
                text("SELECT pg_advisory_xact_lock(hashtext('workflow-schedule'), hashtext(:robot_id))"),
                {"robot_id": robot_id},
            )

    async def workflow_name_exists(self, name: str, workflow_id: str) -> bool:
        name_key = normalized_name(name)
        if self.db.get_bind().dialect.name == "postgresql":
            await self.db.execute(
                text("SELECT pg_advisory_xact_lock(hashtext('workflow-name'), hashtext(:name))"),
                {"name": name_key},
            )
        names = await self.db.scalars(select(RobotWorkflow.name).where(
            RobotWorkflow.id != workflow_id,
            RobotWorkflow.trigger_type != GUEST_SCENARIO_TRIGGER,
        ))
        return any(normalized_name(saved_name) == name_key for saved_name in names)

    async def list_routes_for_map(self, map_id: str) -> Sequence[RobotWorkflow]:
        stmt = select(RobotWorkflow).where(RobotWorkflow.execution_config['route']['map_id'].as_string() == map_id)
        return (await self.db.execute(stmt)).scalars().all()

    async def get_by_id(self, workflow_id: Any) -> Optional[RobotWorkflow]:
        """Fetch a single workflow by ID."""
        stmt = select(RobotWorkflow).where(
            RobotWorkflow.id == workflow_id, RobotWorkflow.trigger_type != GUEST_SCENARIO_TRIGGER)
        res = await self.db.execute(stmt)
        return res.scalar_one_or_none()

    async def has_any(self) -> bool:
        """Check if any workflow exists in database."""
        stmt = select(RobotWorkflow.id).limit(1)
        res = await self.db.execute(stmt)
        return res.scalar_one_or_none() is not None

    async def get_for_update(self, workflow_id: str) -> Optional[RobotWorkflow]:
        result = await self.db.execute(select(RobotWorkflow).where(
            RobotWorkflow.id == workflow_id, RobotWorkflow.trigger_type != GUEST_SCENARIO_TRIGGER)
            .with_for_update().execution_options(populate_existing=True))
        return result.scalar_one_or_none()

    async def list_active_run_ids(self, workflow_id: str) -> Sequence[str]:
        stmt = select(WorkflowRun.id).where(
            WorkflowRun.workflow_id == workflow_id, WorkflowRun.status.in_(ACTIVE_RUN_STATUSES),
            ~WorkflowRun.id.startswith(SCREEN_RUN_PREFIX),
        )
        return (await self.db.scalars(stmt)).all()

    async def has_active_robot_run(self) -> bool:
        stmt = select(WorkflowRun.id).where(
            WorkflowRun.active_robot_id.is_not(None), WorkflowRun.status.in_(ACTIVE_RUN_STATUSES),
        ).limit(1)
        return await self.db.scalar(stmt) is not None

    async def list_guest_scenario_copies(self) -> dict:
        result = await self.db.execute(select(RobotWorkflow.id, RobotWorkflow.execution_config).where(
            RobotWorkflow.trigger_type == GUEST_SCENARIO_TRIGGER))
        return {key: config["guest_scenario_copy"] for key, config in result if "guest_scenario_copy" in config}

    async def save_guest_scenario_copy(self, scenario_id: str, copy: dict) -> bool:
        stmt = insert(RobotWorkflow).values(
            id=scenario_id, name=copy["name"]["vi"], trigger_type=GUEST_SCENARIO_TRIGGER,
            is_active=False, steps=[], execution_config={"guest_scenario_copy": copy},
        )
        stmt = stmt.on_conflict_do_update(
            index_elements=[RobotWorkflow.id],
            set_={"name": stmt.excluded.name, "execution_config": stmt.excluded.execution_config,
                  "updated_at": datetime.utcnow()},
            where=RobotWorkflow.trigger_type == GUEST_SCENARIO_TRIGGER,
        ).returning(RobotWorkflow.id)
        result = await self.db.execute(stmt)
        saved = result.scalar_one_or_none() is not None
        await self.db.commit()
        return saved

    async def seed_defaults(self, core_workflows: List[Dict[str, Any]]) -> None:
        """Seeds default workflows if not already present."""
        for wf_data in sorted(core_workflows, key=lambda workflow: normalized_name(workflow["name"])):
            existing = await self.get_by_id(wf_data["id"])
            if not existing and not await self.workflow_name_exists(wf_data["name"], wf_data["id"]):
                new_wf = RobotWorkflow(
                    id=wf_data["id"],
                    name=wf_data["name"],
                    description=wf_data["description"],
                    trigger_type=wf_data["trigger_type"],
                    is_active=wf_data["is_active"],
                    steps=wf_data["steps"],
                )
                self.db.add(new_wf)
                await self.db.flush()
        await self.db.commit()

    async def upgrade_steps(self, upgrade_step: Callable[[Dict[str, Any]], Optional[Dict[str, Any]]],
                            upgrade_workflow=None) -> List[str]:
        """Apply upgrade_step to every saved step; it returns a replacement step or None.
        Returns the ids of workflows that were rewritten."""
        changed = []
        for wf in await self.list_workflows():
            steps = list(wf.steps or [])
            replaced = [upgrade_step(s) for s in steps]
            updated = [r if r is not None else s for s, r in zip(steps, replaced)]
            if upgrade_workflow:
                updated = upgrade_workflow(wf.id, updated)
            if updated != steps:
                wf.steps = updated
                wf.updated_at = datetime.utcnow()
                changed.append(wf.id)
        if changed:
            await self.db.commit()
        return changed
