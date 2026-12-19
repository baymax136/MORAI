package com.huivos.morai;

import static org.junit.Assert.*;
import org.junit.Test;

public class BackgroundSequenceTest {
    private final float[] background={1,0};
    private final float[] owner={0,1};

    private SpeakerTurn clip(int frame) {
        var t=new SpeakerTurn();
        t.frameId=frame;
        t.frames=70;
        t.high=.1;
        t.opening=t.previous=background;
        t.confirmed=true;
        t.reason="candidate";
        t.readings.add(new SpeakerTurn.Reading(0,50,.1,1));
        t.readings.add(new SpeakerTurn.Reading(20,70,.1,.82));
        return t;
    }

    @Test public void needsAConfirmedOriginalAndContinuousCoverage() {
        var chain=new BackgroundSequence();
        var first=clip(15);
        var next=clip(16);
        assertFalse(chain.continues(next,background,768,3));
        first.confirmed=false;
        chain.finish(first,background,true,3);
        assertFalse(chain.continues(next,background,768,3));
        first.confirmed=true;
        chain.finish(first,background,true,3);
        assertTrue(chain.continues(next,background,768,3));
        assertFalse(chain.continues(next,background,1201,3));
        assertFalse(chain.continues(next,background,0,1));
        assertFalse(chain.continues(next,owner,768,3));
        assertFalse(chain.continues(clip(17),background,768,3));
        next.previous=owner;
        assertFalse(chain.continues(next,background,768,3));
        next.previous=background;
        next.high=.62;
        assertFalse(chain.continues(next,background,768,3));
        next.high=.1;
        next.readings.remove(0);
        assertFalse(chain.continues(next,background,768,3));
        chain.clear();
        assertFalse(chain.continues(clip(16),background,0,3));
        assertEquals(1f,background[0],0);
    }

    @Test public void chainExpiresAndCannotDriftOnOwnerReturn() {
        var chain=new BackgroundSequence();
        chain.finish(clip(1),background,true,2);
        for(int i=2;i<=4;i++) {
            var next=clip(i);
            assertTrue(chain.continues(next,background,480,2));
            next.detail="sequence";
            chain.finish(next,background,true,2);
        }
        assertFalse(chain.continues(clip(5),background,480,2));
        var returned=clip(5);
        returned.reason="same";
        chain.finish(returned,owner,true,2);
        assertFalse(chain.continues(clip(6),background,0,2));
        chain.finish(clip(7),background,false,3);
        assertFalse(chain.continues(clip(8),background,0,3));
    }
}
