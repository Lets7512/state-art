#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum JobPhase {
    Queued,
    Leased,
    Running,
    Completed,
    DeadLetter,
}

#[derive(Debug)]
pub struct WorkerTask {
    pub id: u64,
    pub phase: JobPhase,
    pub attempt: u8,
    pub max_attempts: u8,
}

impl WorkerTask {
    pub fn new(id: u64, max_attempts: u8) -> Self {
        Self {
            id,
            phase: JobPhase::Queued,
            attempt: 0,
            max_attempts,
        }
    }

    pub fn acquire_lease(&mut self, worker_ready: bool) -> Result<JobPhase, &'static str> {
        if self.phase != JobPhase::Queued {
            return Err("invalid_phase_for_lease");
        }
        if !worker_ready {
            return Ok(self.phase);
        }
        self.phase = JobPhase::Leased;
        self.attempt += 1;
        Ok(self.phase)
    }

    pub fn execute_step(&mut self, heartbeat_ok: bool, output_valid: bool) -> JobPhase {
        match self.phase {
            JobPhase::Leased => {
                if heartbeat_ok {
                    self.phase = JobPhase::Running;
                } else {
                    self.requeue_or_dead_letter();
                }
            }
            JobPhase::Running => {
                if output_valid {
                    self.phase = JobPhase::Completed;
                } else {
                    self.requeue_or_dead_letter();
                }
            }
            other => return other,
        }
        self.phase
    }

    fn requeue_or_dead_letter(&mut self) {
        if self.attempt >= self.max_attempts {
            self.phase = JobPhase::DeadLetter;
        } else {
            self.phase = JobPhase::Queued;
        }
    }
}
