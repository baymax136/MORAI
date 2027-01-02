package com.huivos.morai;

import static com.huivos.morai.SpeechWindow.FRAME;
import static org.junit.Assert.*;
import java.util.Arrays;
import java.util.List;
import org.junit.Test;

public class SpeakerVideoTest {
    @Test public void quietLastWordsNeedTheirOwnAudiblePauseAndNoOwnerReturn() {
        for (int mode=0;mode<=5;mode++) {
            var check=trained();
            var clip=record(check,34,.04f,23,34,mode==2?.05f:.04f);
            var before=new float[32*FRAME];
            Arrays.fill(before,mode==1?0f:mode==3?.05f:.04f);
            clip.preceding=before;
            clip.frameId=8;
            assertFalse(check.compare(clip,mode!=4,mode==5?1770:2304,()->true));
            assertEquals("case "+mode,mode==0,clip.confirmed);
            if (clip.confirmed) {
                assertEquals("pausePair",clip.detail);
                assertEquals(5,clip.checks);
                assertEquals("tail",clip.reason);
            }
            for(float v:before) assertEquals(0f,v,0f);
            check.release();
        }
    }

    @Test public void precedingPauseExcludesPrerollAndCannotLeakToTheNextUtterance() {
        var ring=new PauseAudio();
        assertNull(ring.preceding(0));
        for(int i=0;i<60;i++) {
            float[] data=new float[FRAME];
            Arrays.fill(data,i>=51?MAIN:VIDEO);
            ring.idle(data);
        }
        float[] sample=ring.preceding(9*FRAME);
        assertEquals(32*FRAME,sample.length);
        for(float level:sample) assertEquals(VIDEO,level,0f);
        ring.begin(9*FRAME);
        assertNull(ring.preceding(0));
        ring.close();
    }

    @Test public void forcedBoundaryCanRequestAClippedWordButNotAnArbitraryNoun() {
        assertTrue(SpeechWindow.checkEnding("切换到键盘输"));
        assertTrue(SpeechWindow.checkEnding("并没有结束本轮语音输。"));
        assertFalse(SpeechWindow.checkEnding("今天比赛谁会输"));
        assertTrue(SpeechWindow.checkEnding("按钮保持原来的颜。"));
        assertTrue(SpeechWindow.checkEnding("创建一个聊天项"));
        assertFalse(SpeechWindow.checkEnding("有很多个选项。"));
        assertFalse(SpeechWindow.checkEnding("按钮保持原来的颜色。"));
    }
    private static final float MAIN = .30f, ALSO_MAIN = .22f, VIDEO = .09f, OTHER = .13f;

    private static SpeechSpeakerCheck checker() {
        var check = new SpeechSpeakerCheck(samples -> {
            float level = samples[samples.length/2];
            if (level == MAIN) return new float[]{1,0,0,0};
            if (level == ALSO_MAIN) return new float[]{.70f,.71414f,0,0};
            if (level == VIDEO) return new float[]{0,0,1,0};
            return new float[]{0,0,0,1};
        });
        check.enableFocus(new SpeakerMask());
        return check;
    }

    private static SpeakerTurn record(SpeechSpeakerCheck check, int frames, float base, int from, int to, float value) {
        var turn = new SpeakerTurn();
        float[] block = new float[FRAME];
        for (int i=0;i<frames;i++) {
            Arrays.fill(block,i >= from && i < to ? value : base);
            int end = turn.append(block);
            boolean first = !check.hasReference();
            if (end > 0 && (!first || end == 100))
                check.probe(turn,turn.clip(first ? 0 : end-50,end),end,first);
        }
        return turn;
    }

    private static SpeakerTurn say(SpeechSpeakerCheck check, int frames, float value) {
        return record(check,frames,value,0,0,0);
    }

    private static SpeechSpeakerCheck trained() {
        var check=new SpeechSpeakerCheck(samples->{
            float v=samples[samples.length/2];
            if (v==.04f || v==VIDEO) return new float[]{0,0,0,1};
            if (v==.23f) return new float[]{.8f,0,.6f,0};
            if (v==ALSO_MAIN) return new float[]{.8f,.6f,0,0};
            return new float[]{1,0,0,0};
        });
        check.enableFocus(new SpeakerMask());
        for(float level:new float[]{MAIN,ALSO_MAIN,.23f})
            check.compare(say(check,90,level),true,640,()->true);
        assertEquals(3,check.references());
        return check;
    }

    @Test public void shortInterjectionRequiresThreeCoveringVotesAndNeverFiltersOnItsOwn() {
        for (int mode=0;mode<9;mode++) {
            var check=trained();
            var t=say(check,mode==3?11:21,mode==1?MAIN:mode==7?.22f:VIDEO);
            t.append(new float[24*FRAME]);
            t.stopped=mode==2;
            t.incomplete=mode==4;
            int[] budget={mode==5?2:10};
            assertFalse(check.compare(t,mode!=6,mode==8?128:640,()->--budget[0]>=0));
            assertEquals("mode "+mode,mode==0,t.confirmed);
            if (mode==0) {
                assertEquals("interlude",t.reason);
                assertEquals("shortContrast",t.detail);
                assertEquals(3,t.checks);
                assertTrue(t.shortCheck);
                assertEquals(0,t.high,.001);
            }
            assertEquals(3,check.references());
            check.release();
        }
    }

    @Test public void shortCheckVetoesOwnerOnEitherEdgeAndNoFilterWithoutThreeAnchors() {
        for (int mode=0;mode<3;mode++) {
            var check=mode==2?checker():trained();
            if (mode==2) check.compare(say(check,90,MAIN),true,640,()->true);
            var clip=record(check,32,VIDEO,mode==0?10:18,mode==0?14:22,.05f);
            clip.append(new float[8*FRAME]);
            assertFalse(check.compare(clip,true,768,()->true));
            assertFalse(clip.confirmed);
            if (mode==2) assertFalse(clip.shortCheck);
            else assertTrue(clip.shortCheck);
            check.release();
        }
    }

    @Test public void subsecondContinuationNeedsThreeVotesAndAnAdjacentConfirmedSpeaker() {
        for(int mode=0;mode<6;mode++) {
            var check=trained();
            var intro=say(check,74,VIDEO);
            intro.frameId=8;
            assertTrue(check.compare(intro,true,1300,()->true));
            var last=record(check,24,VIDEO,16,24,mode==1?.05f:VIDEO);
            last.frameId=mode==2?10:9;
            last.stopped=mode!=3;
            assertFalse(check.compare(last,mode!=4,mode==5?1100:700,()->true));
            assertEquals(mode==0,last.confirmed);
            if(mode==0) {
                assertEquals("sequenceEnd",last.detail);
                assertEquals(3,last.checks);
            }
            check.release();
        }
    }

    @Test public void softPrefixRequiresASpeakerChangeAndAlignedTokenTimes() {
        String text="远处传来，继续讲下去";
        float[] times={.44f,.66f,.82f,.98f,1.06f,1.36f,1.6f,1.86f,2.22f,2.56f};
        for(int mode=0;mode<4;mode++) {
            var check=trained();
            var t=record(check,150,MAIN,0,24,mode==1?.05f:.04f);
            assertFalse(check.compare(t,mode!=2,1400,()->true,text.split(""),times));
            var found=t.align(text,text.split(""),mode==3?new float[10]:times);
            if(mode==0) {
                assertEquals(List.of(new SpeakerTurn.Cut(0,4)),found);
                assertEquals(found,t.quietCuts);
                assertTrue(t.align("其他"+text,text.split(""),times).isEmpty());
            } else assertTrue(found.isEmpty());
            check.release();
        }
    }

    @Test public void softPassageStopsOnDeadlineAndKeepsOwnerReturn() {
        var check=trained();
        var t=record(check,190,MAIN,75,121,.04f);
        int[] allowed={2};
        assertFalse(check.compare(t,true,1100,()->--allowed[0]>=0,new String[]{"字"},new float[]{.9f}));
        assertTrue(t.quiet.isEmpty());
        assertTrue(t.islands.isEmpty());
        check.release();
    }

    @Test public void learnsLocalMainVoiceAfterVideoStartsWithoutPreenrollment() {
        for (int start : new int[]{100,125,156}) {
            var check = checker();
            var turn = record(check,240,MAIN,start,240,VIDEO);
            assertFalse(check.compare(turn,true,0,()->true));
            assertEquals(1,check.references());
            var next = record(check,240,ALSO_MAIN,148,240,VIDEO);
            assertFalse(check.compare(next,true,0,()->true));
            assertEquals(2,check.references());
            assertTrue(next.learned);
            assertEquals(1,check.learned());
            assertNull(next.localOwner);
            assertNull(next.other);
            assertTrue(check.accept(new float[]{.70f,.71414f,0,0}) > .85);
            assertTrue(check.accept(new float[]{0,0,1,0}) < .1);
            check.release();
            assertEquals(0,check.references());
        }
    }

    @Test public void droppedOrAbortedWindowsCannotTeachAPartialReference() {
        var check = checker();
        check.compare(say(check,90,MAIN),true,0,()->true);
        for (boolean interrupted : new boolean[]{true,false}) {
            var turn = record(check,195,ALSO_MAIN,115,195,VIDEO);
            turn.incomplete = interrupted;
            assertFalse(check.compare(turn,true,0,()->interrupted));
            assertNull(turn.localOwner);
            assertEquals(1,check.references());
        }
    }

    @Test public void singleAnchorCanVerifyContinuousSpeechButNeedsAlignedWords() {
        String text = "春天来了，主讲人继续讲话";
        String[] tokens = text.split("");
        float[] times = {0,.46f,.9f,1.48f,1.6f,1.9f,2.4f,2.8f,3.2f,3.8f,4.3f,5.32f};
        for (boolean filter : new boolean[]{true,false}) {
            var check = checker();
            check.compare(say(check,90,MAIN),true,0,()->true);
            var turn = record(check,180,MAIN,0,55,VIDEO);
            assertFalse(check.compare(turn,filter,1100,()->true,tokens,times));
            assertEquals(filter,turn.single);
            assertEquals(filter ? 1 : 0,check.singleChecks());
            if (filter) {
                assertEquals(List.of(new SpeakerTurn.Cut(0,4)),turn.align(text,tokens,times));
                assertTrue(turn.align("春天过去了，主讲人继续讲话",tokens,times).isEmpty());
            } else assertTrue(turn.islands.isEmpty());
        }
    }

    @Test public void lateShortReplyNeedsKnownBackgroundAndTwoMatchingVotes() {
        var check = checker();
        check.compare(say(check,90,MAIN),true,0,()->true);
        assertFalse(check.compare(say(check,20,VIDEO),true,4864,()->true));
        assertTrue(check.compare(say(check,90,VIDEO),true,850,()->true));
        for (int size : new int[]{12,19,23,29,35}) {
            var clip = say(check,size,VIDEO);
            assertTrue(check.compare(clip,true,4864,()->true));
            assertEquals("shortVideo",clip.detail);
            assertTrue(clip.confirmed);
            assertFalse(check.compare(say(check,size,MAIN),true,4864,()->true));
            assertFalse(check.compare(say(check,size,OTHER),true,4864,()->true));
            assertFalse(check.compare(say(check,size,VIDEO),false,4864,()->true));
            assertFalse(check.compare(say(check,size,VIDEO),true,1200,()->true));
        }
        assertFalse(check.compare(say(check,11,VIDEO),true,4864,()->true));
        int[] budget={1};
        assertFalse(check.compare(say(check,22,VIDEO),true,4864,()->budget[0]-- > 0));
        assertEquals(16,check.shortChecks());
        check.release();
        check.compare(say(check,90,MAIN),true,0,()->true);
        assertFalse(check.compare(say(check,20,VIDEO),true,4864,()->true));
    }

    @Test public void distantUnseenTailIsAHintOnlyWithOwnerReferencesAndQuietBoundaries() {
        var check = checker();
        for (int i=0;i<3;i++) check.compare(say(check,95,MAIN),true,500,()->true);
        assertTrue(check.references()>=2);
        for (var voice : new float[]{MAIN,VIDEO,ALSO_MAIN}) {
            var turn = record(check,47,0,0,31,voice);
            assertFalse(check.compare(turn,true,2700,()->true));
            assertEquals(voice==VIDEO,"tail".equals(turn.reason));
            if (voice==VIDEO) {
                assertTrue(turn.confirmed);
                assertEquals(3,turn.checks);
                assertEquals("tailVoice",turn.detail);
            }
        }
        for (int gap : new int[]{900,2200,3500}) {
            var clip = say(check,31,VIDEO);
            assertFalse(check.compare(clip,true,gap,()->true));
            assertNotEquals("tail",clip.reason);
        }
        var interrupted=record(check,47,0,0,31,VIDEO);
        int[] slots={3};
        assertFalse(check.compare(interrupted,true,3000,()->slots[0]-->0));
        assertFalse(interrupted.confirmed);
        check.release();
    }

    private static PauseAudio.Clip pauseExample(PauseAudio history,float a,float b,float end) {
        float[] block=new float[FRAME];
        for (int i=0;i<120;i++) {
            Arrays.fill(block,i<72?a:b);
            history.idle(block);
        }
        var sample=history.begin(0);
        assertNotNull(sample);
        Arrays.fill(block,end);
        for (int i=0;i<60;i++) assertTrue(sample.append(block));
        return sample;
    }

    @Test public void backgroundRequiresTwoDisjointViewsAndReturningOwnerVetoesRemoval() {
        var check=checker();
        for (int i=0;i<3;i++) check.compare(say(check,95,MAIN),true,500,()->true);
        var history=new PauseAudio();
        for (int variant=0;variant<7;variant++) {
            var turn=record(check,60,0,0,32,variant==2?MAIN:VIDEO);
            var clip=pauseExample(history,variant==1?OTHER:VIDEO,variant==3?MAIN:VIDEO,variant==4?OTHER:VIDEO);
            turn.pause=clip;
            int[] steps={variant==6?3:Integer.MAX_VALUE};
            assertFalse(check.compare(turn,variant!=5,5000,()->steps[0]-- > 0));
            assertEquals("variant "+variant,variant==0,"pauseVoice".equals(turn.detail));
            assertEquals("variant "+variant+" "+turn.detail,variant==0,turn.confirmed);
            if (variant==3) assertEquals("pauseMismatch",turn.detail);
            if (variant==0) {
                assertEquals("tail",turn.reason);
                assertEquals(4,turn.checks);
                assertEquals(1,turn.backgroundMatch,.001);
            }
            assertEquals(0,clip.used);
            assertEquals(0,clip.speech[FRAME],0);
            assertEquals(0,clip.last[FRAME],0);
        }
        history.close();
        check.release();
    }

    @Test public void lastSyllableNeedsAnAudibleBackgroundAndIndependentAgreement() {
        var check=checker();
        for(int i=0;i<6;i++) check.compare(say(check,96,MAIN),true,500,()->true);
        var history=new PauseAudio();
        float[] block=new float[FRAME];
        for(int variant=0;variant<8;variant++) {
            Arrays.fill(block,variant==1?0:variant==2?OTHER:variant==3?MAIN:VIDEO);
            for(int j=0;j<38;j++) history.idle(block);
            // A rejected endpoint resets idle enrollment but not history.
            assertNull(history.begin(0));
            Arrays.fill(block,variant==4?MAIN:VIDEO);
            for(int j=0;j<18;j++) history.observe(block);
            var turn=say(check,18,VIDEO);
            turn.ending=history.ending(turn.length);
            var clip=turn.ending;
            assertNotNull(clip);
            history.boundary();
            assertNull(history.ending(turn.length));
            int[] budget={variant==5?4:40};
            assertFalse(check.compare(turn,variant!=6,variant==7?640:1000,()->budget[0]-- > 0));
            assertEquals("case "+variant,variant==0,turn.confirmed);
            if (variant==0) {
                assertEquals(4,turn.checks);
                assertEquals("tail",turn.reason);
                assertEquals("endVoice",turn.detail);
            }
            assertNull(turn.ending);
            assertEquals(0,clip.before()[0],0);
            assertEquals(0,clip.speech()[0],0);
        }
        history.close();
        check.release();
    }

    @Test public void weakReturningOwnerVetoesAnOtherwiseConsistentSoundtrack() {
        var check=new SpeechSpeakerCheck(samples -> samples[samples.length/2]==VIDEO ?
            new float[]{0,1} : new float[]{1,0});
        check.enableFocus(new SpeakerMask());
        for(int i=0;i<6;i++) check.compare(say(check,96,MAIN),true,500,()->true);
        var turn=say(check,20,VIDEO);
        var before=new float[28*FRAME];
        var end=new float[20*FRAME];
        Arrays.fill(before,VIDEO);
        Arrays.fill(end,VIDEO);
        Arrays.fill(end,13*FRAME,end.length,.10f);
        turn.ending=new PauseAudio.Ending(before,end);
        assertFalse(check.compare(turn,true,1100,()->true));
        assertEquals(4,turn.checks);
        assertFalse(turn.confirmed);
        assertEquals("owner",turn.detail);
        check.release();
    }

    @Test public void idleRingExcludesLeadInAndErasesSkippedOrLongTurns() {
        var history=new PauseAudio();
        float[] block=new float[FRAME];
        for(int i=0;i<104;i++) history.idle(block);
        assertNull(history.begin(9*FRAME));
        for(int i=0;i<135;i++) {
            Arrays.fill(block,i>=126?MAIN:i>=78?VIDEO:OTHER);
            history.idle(block);
        }
        var clip=history.begin(9*FRAME);
        assertEquals(OTHER,clip.first[0],0);
        assertEquals(VIDEO,clip.last[clip.last.length-1],0);
        assertEquals(MAIN,clip.speech[0],0);
        assertFalse(clip.append(new float[3*SpeechWindow.RATE]));
        assertEquals(0,clip.first[0],0);
        var abandoned=pauseExample(history,VIDEO,VIDEO,VIDEO);
        history.close();
        assertEquals(0,abandoned.used);
        assertEquals(0,abandoned.last[0],0);
        assertNull(history.begin(0));
    }

    @Test public void newSoundtrackNeedsEvidenceFromAnEarlierTurnToContinue() {
        var check = checker();
        check.compare(say(check,90,MAIN),true,0,()->true);
        var first = say(check,85,VIDEO);
        first.continuedBackground = true;
        assertFalse(check.compare(first,true,200,()->true));
        var next = say(check,85,VIDEO);
        next.continuedBackground = true;
        assertTrue(check.compare(next,true,200,()->true));
        assertEquals("soundtrack",next.detail);
        var change = say(check,85,OTHER);
        change.continuedBackground = true;
        assertFalse(check.compare(change,true,200,()->true));
    }
}
