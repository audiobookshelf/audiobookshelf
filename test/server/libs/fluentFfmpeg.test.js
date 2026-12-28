const { expect } = require('chai')
const sinon = require('sinon')

const Ffmpeg = require('../../../server/libs/fluentFfmpeg')

describe('fluentFfmpeg timeout SIGKILL escalation', () => {
  afterEach(() => {
    sinon.restore()
  })

  const setupCommand = (timeoutSeconds) => {
    const ffmpegProc = { kill: sinon.spy() }
    const ring = { get: () => '', callback: sinon.spy() }
    let capturedEndCB = null

    sinon.stub(Ffmpeg.prototype, '_prepare').callsFake(function (cb) {
      cb(null, ['-i', 'input.m4b', 'output.jpg'])
    })
    sinon.stub(Ffmpeg.prototype, '_spawnFfmpeg').callsFake(function (_args, _opts, processCB, endCB) {
      capturedEndCB = endCB
      processCB(ffmpegProc, ring, ring)
    })

    const cmd = Ffmpeg('input.m4b', { timeout: timeoutSeconds }).output('output.jpg')
    let emittedError = null
    cmd.on('error', (err) => {
      emittedError = err
    })
    cmd.run()

    return {
      ffmpegProc,
      getEmittedError: () => emittedError,
      triggerEnd: (err) => capturedEndCB(err, ring, ring)
    }
  }

  it('emits timeout error and escalates to SIGKILL after 1s when ffmpeg ignores SIGTERM', async () => {
    const clock = sinon.useFakeTimers()
    const { ffmpegProc, getEmittedError } = setupCommand(2)

    await clock.tickAsync(2000)
    expect(getEmittedError()).to.be.an('error')
    expect(getEmittedError().message).to.include('process ran into a timeout (2s)')
    expect(ffmpegProc.kill.calledOnceWithExactly()).to.be.true

    await clock.tickAsync(1000)
    expect(ffmpegProc.kill.calledWith('SIGKILL')).to.be.true
  })

  it('clears the SIGKILL fallback timer when ffmpeg exits after SIGTERM', async () => {
    const clock = sinon.useFakeTimers()
    const { ffmpegProc, getEmittedError, triggerEnd } = setupCommand(2)

    await clock.tickAsync(2000)
    expect(getEmittedError()).to.be.an('error')
    expect(ffmpegProc.kill.calledOnceWithExactly()).to.be.true

    triggerEnd(new Error('ffmpeg was killed with signal SIGTERM'))
    await clock.tickAsync(1000)
    expect(ffmpegProc.kill.calledWith('SIGKILL')).to.be.false
  })
})
